import { GraphQLError } from 'graphql'
import { enforceFeatureGate } from './feature-gates'
import { enforceLicenseGate } from './license-gate'

import type { GraphQLContext } from '../../types/context'
import {
  TEMPORARY_SESSION_ACCOUNT_ALLOWLIST,
  TEMPORARY_SESSION_DENYLIST
} from '../../../modules/auth/infrastructure/services/temporary-session.guard'

import {
  getMembership,
  isValidStoreId,
  type StoreMembership
} from './access-resolver'

import {
  MUTATION_POLICIES,
  QUERY_POLICIES,
  type OperationPolicy
} from './operation-policies'

import {
  hasPermission,
  type PermissionAction
} from './permission-catalog'

export const AUTH_ERRORS = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  TENANT_ACCESS_DENIED: 'TENANT_ACCESS_DENIED'
} as const

type AuthorizationErrorCode = keyof typeof AUTH_ERRORS

type Resolver = (
  parent: unknown,
  args: unknown,
  context: GraphQLContext,
  info: unknown
) => unknown

/**
 * Throws a standardized authorization error.
 */
const fail = (
  code: AuthorizationErrorCode,
  message: string
): never => {
  // Only authentication failures change the HTTP status. Permission denials
  // stay field-level errors (HTTP 200) so the rest of the operation resolves
  // and the client does not treat them as an expired session.
  throw new GraphQLError(message, {
    extensions: code === 'UNAUTHENTICATED'
      ? { code, http: { status: 401 } }
      : { code }
  })
}

/**
 * Retrieves the store identifier sent by the client.
 *
 * This identifier is not trusted until membership
 * has been successfully verified.
 */
const storeOf = (
  context: GraphQLContext
): string | null => {
  const value =
    typeof context?.restaurant === 'string'
      ? context.restaurant.trim()
      : ''

  return value || null
}

/**
 * Resolves the authenticated user's membership
 * within the requested store.
 *
 * The access resolver is responsible for caching
 * membership information within the request.
 */
export const loadAccess = async (
  context: GraphQLContext
): Promise<StoreMembership | null> => {
  const userId = context?.User?.id
  const idStore = storeOf(context)

  if (
    !userId ||
    !idStore ||
    !isValidStoreId(idStore)
  ) {
    context.access = null

    return null
  }

  const membership = await getMembership(
    context,
    userId,
    idStore
  )

  if (membership && context.req) {
    await assertDeviceAdmitted(context, idStore, membership.isOwner)
  }

  context.access = membership

  return membership
}

/**
 * Stores that require paired devices reject operations from an unpaired network device, also
 * for sessions opened before the requirement or before a revocation (short cache in the service).
 * Loaded lazily: the module depends on auth services that import this file.
 */
const assertDeviceAdmitted = async (context: GraphQLContext, idStore: string, isOwner: boolean): Promise<void> => {
  const [{ devicePairing, announceEmployeeEntry }, { deviceOriginOf }, { DevicePairingError }] = await Promise.all([
    import('../../../modules/device_pairing/main/device-pairing.factory'),
    import('../../../modules/device_pairing/interfaces/http/device-origin'),
    import('../../../modules/device_pairing/domain/device-pairing')
  ])
  const origin = deviceOriginOf(context.req)
  try {
    await devicePairing().assertAllowed(idStore, origin)
    // Who is working in which store from this browser (device list); memory only.
    const userId = context?.User?.id
    if (userId) {
      devicePairing().notePresence(origin, String(userId), idStore)
      // An employee switching into this store from another one of the same account: tell the store.
      const previous = devicePairing().rememberStore(origin, String(userId), idStore)
      if (previous !== undefined && previous !== idStore) {
        void announceEmployeeEntry({ idStore, isOwner, user: { id: String(userId) }, origin, via: 'SWITCH' })
      }
    }
  } catch (error) {
    if (error instanceof DevicePairingError) {
      throw new GraphQLError(error.message, { extensions: { code: 'DEVICE_NOT_PAIRED' } })
    }
    throw error
  }
}

/**
 * Validates a specific permission against the
 * previously resolved tenant membership.
 *
 * Used by application services that require
 * additional resource-level authorization.
 */
/**
 * Mismo criterio que la configuración STORE (app_configurations): `settings:update` y propietario.
 * R2.08: lo exige el cambio de la fiscalidad del producto (taxCode/priceIncludesTax).
 */
export const canManageStoreSettings = (context: GraphQLContext): boolean =>
  Boolean(context.access?.isOwner && hasPermission(context.access.permissions, 'settings', 'update'))

export const requirePermission = (
  context: GraphQLContext,
  view: string,
  action: PermissionAction
): StoreMembership => {
  const access = context.access

  if (!access) {
    return fail(
      'TENANT_ACCESS_DENIED',
      'No perteneces a este comercio.'
    )
  }

  if (
    !hasPermission(
      access.permissions,
      view,
      action
    )
  ) {
    return fail(
      'FORBIDDEN',
      'No tienes permiso para realizar esta acción.'
    )
  }

  return access
}

/**
 * Enforces the authorization policy assigned
 * to a GraphQL root operation.
 *
 * public:
 *   Does not require authentication.
 *
 * account:
 *   Requires authentication but does not depend
 *   on an existing store or tenant membership.
 *
 * authenticated:
 *   Requires authentication and validates tenant
 *   membership when a store header is supplied.
 *
 * member:
 *   Requires an active tenant membership.
 *
 * owner:
 *   Requires ownership of the active store.
 *
 * permission:
 *   Requires an active membership and at least
 *   one of the configured permissions.
 *
 * Unknown operations are denied by default.
 */
export const enforcePolicy = async (
  policy: OperationPolicy | undefined,
  context: GraphQLContext
): Promise<void> => {
  /* =====================================================
   * DENY BY DEFAULT
   * ===================================================== */

  if (!policy || policy.kind === 'deny') {
    return fail(
      'FORBIDDEN',
      'Operación no permitida.'
    )
  }

  /* =====================================================
   * PUBLIC OPERATIONS
   * ===================================================== */

  if (policy.kind === 'public') {
    return
  }

  /* =====================================================
   * AUTHENTICATION
   * ===================================================== */

  const userId = context?.User?.id

  if (!userId) {
    return fail(
      'UNAUTHENTICATED',
      'Debes iniciar sesión.'
    )
  }

  /* =====================================================
   * ACCOUNT-SCOPED OPERATIONS
   *
   * These operations do not belong to an existing
   * tenant and must not depend on its membership.
   *
   * Example:
   * - newRegisterStore
   * ===================================================== */

  if (policy.kind === 'account') {
    return
  }

  /* =====================================================
   * STORE CONTEXT
   * ===================================================== */

  const idStore = storeOf(context)

  /* =====================================================
   * AUTHENTICATED OPERATIONS
   *
   * Preserve the existing policy behavior.
   * ===================================================== */

  if (policy.kind === 'authenticated') {
    if (idStore) {
      const access = await loadAccess(context)

      if (!access) {
        return fail(
          'TENANT_ACCESS_DENIED',
          'No perteneces a este comercio.'
        )
      }
    }

    return
  }

  /* =====================================================
   * TENANT-SCOPED OPERATIONS
   * ===================================================== */

  const access = await loadAccess(context)

  if (!access) {
    return fail(
      'TENANT_ACCESS_DENIED',
      'No perteneces a este comercio.'
    )
  }

  /* =====================================================
   * ACTIVE MEMBERSHIP
   * ===================================================== */

  if (policy.kind === 'member') {
    return
  }

  /* =====================================================
   * STORE OWNERSHIP
   * ===================================================== */

  if (policy.kind === 'owner') {
    if (!access.isOwner) {
      return fail(
        'FORBIDDEN',
        'Solo el propietario del comercio puede realizar esta acción.'
      )
    }

    return
  }

  /* =====================================================
   * ROLE-BASED PERMISSIONS
   * ===================================================== */

  const allowed = policy.anyOf.some(
    ([view, action]) => {
      return hasPermission(
        access.permissions,
        view,
        action
      )
    }
  )

  if (!allowed) {
    return fail(
      'FORBIDDEN',
      'No tienes permiso para realizar esta acción.'
    )
  }
}

/**
 * Wraps a resolver with its authorization policy.
 */
/**
 * A temporary store session only reaches store operations: no account-level
 * changes (identity, password, store creation) and no store switching.
 */
export const enforceTemporaryScope = (
  name: string,
  policy: OperationPolicy | undefined,
  context: GraphQLContext
): void => {
  if (!context?.temporarySession) return

  if (TEMPORARY_SESSION_DENYLIST.has(name)) {
    return fail('FORBIDDEN', 'No disponible en una sesión temporal.')
  }

  if (policy?.kind === 'account' && !TEMPORARY_SESSION_ACCOUNT_ALLOWLIST.has(name)) {
    return fail('FORBIDDEN', 'No disponible en una sesión temporal.')
  }
}

const wrapField = (
  resolver: Resolver,
  policy: OperationPolicy | undefined,
  name = '',
  isMutation = false
): Resolver => {
  return async (
    parent,
    args,
    context,
    info
  ) => {
    enforceTemporaryScope(name, policy, context)

    await enforcePolicy(
      policy,
      context
    )

    if (isMutation) await enforceLicenseGate(name, context)

    await enforceFeatureGate(name, context)

    return await resolver(
      parent,
      args,
      context,
      info
    )
  }
}

/**
 * Applies authorization to all resolver functions
 * belonging to a GraphQL root object.
 */
const wrapRoot = (
  root: Record<string, unknown> | undefined,
  policies: Record<string, OperationPolicy>,
  isMutation = false
): Record<string, unknown> | undefined => {
  if (!root) {
    return root
  }

  return Object.fromEntries(
    Object.entries(root).map(
      ([name, resolver]) => {
        if (typeof resolver !== 'function') {
          return [name, resolver]
        }

        return [
          name,

          wrapField(
            resolver as Resolver,
            policies[name],
            name,
            isMutation
          )
        ]
      }
    )
  )
}

/**
 * Applies centralized authorization to all
 * GraphQL Query and Mutation resolvers.
 *
 * Operations without an explicit policy
 * are denied by default.
 */
export const applyAuthorization = <
  T extends Record<string, unknown>
>(
  resolvers: T
): T => {
  return {
    ...resolvers,

    Query: wrapRoot(
      resolvers.Query as Record<string, unknown>,
      QUERY_POLICIES
    ),

    Mutation: wrapRoot(
      resolvers.Mutation as Record<string, unknown>,
      MUTATION_POLICIES,
      true
    )
  }
}
