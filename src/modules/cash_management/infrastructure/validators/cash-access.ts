import { currentAuthVersion, tokenAuthVersion } from '@modules/auth/infrastructure/services/auth-version.service'
import { JwtTokenService } from '@modules/auth/infrastructure/services/jwt-token.service'
import { checkTemporarySession } from '@modules/auth/infrastructure/services/temporary-session.guard'
import { enforcePolicy } from '@shared/infrastructure/authorization/authorize'
import {
 CASH_CLOSE_GRANTS, CASH_OPEN_GRANTS, CASH_OUT_GRANTS, CASH_READ_GRANTS, CASH_REPORT_GRANTS
} from '@shared/infrastructure/authorization/cash-shift'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import type { GraphQLContext } from '@shared/types/context'
import { ContextValidator } from '@shared/utils/context-validator'
import { posEnv } from '@shared/utils/pos-env'
import { GraphQLError } from 'graphql'

import type { Actor } from '../../application/use-cases/cash-operations'
import { id,requireRule } from '../../domain/services/cash-money'

export type CashPermission = 'read'|'report'|'manage'|'open'|'collect'|'move'|'spend'|'close'|'approve'|'audit'
/** Explicit opt-in: roles and allowlist are OFF for the requested development pilot.
 * Do not use unrestricted settings on a multi-user production installation.
 * Physical custody, authenticated context, tenant, money and state are never bypassed.
 */
export const CASH_ACCESS_CONFIG = Object.freeze({
  validatePermissions: posEnv('CASH_VALIDATE_PERMISSIONS') === 'true',
  validateEnabledStores: posEnv('CASH_VALIDATE_STORES') === 'true',
  enforceBlindCount: posEnv('CASH_ENFORCE_BLIND_COUNT') !== 'false'
})
/** Backwards-compatible alias for local resolvers updated in the prior fix. */
export const VALIDATE_CASH_ACCESS = CASH_ACCESS_CONFIG.validatePermissions
function jsonEnv(name:string):unknown { try{return JSON.parse(posEnv(name)??'null')}catch{return null} }
export function cashEnabled(store:string):boolean {
  if(!CASH_ACCESS_CONFIG.validateEnabledStores) return true
  const stores=jsonEnv('CASH_STORES')

  return Array.isArray(stores)&&stores.includes(store)
}
/** Cash permission → RBAC grants (any of). Single source of truth: roles. */
const CASH_RBAC:Record<CashPermission,ReadonlyArray<readonly [string,string]>>={
  read:CASH_READ_GRANTS,
  report:CASH_REPORT_GRANTS,
  audit:[['finance','read']],
  manage:[['finance','update']],
  open:CASH_OPEN_GRANTS,
  collect:[['orders','create'],['finance','create']],
  move:CASH_OPEN_GRANTS,
  spend:CASH_OUT_GRANTS,
  close:CASH_CLOSE_GRANTS,
  approve:[['finance','approve']]
}

export function permission(actor:Actor,perm:CashPermission):boolean {
  if(actor.rbac){
    if(actor.rbac.isOwner)return true

    return CASH_RBAC[perm].some(([view,action])=>actor.rbac!.permissions[view]?.includes(action))
  }
  if(!CASH_ACCESS_CONFIG.validatePermissions)return true
  const config=jsonEnv('CASH_GRANTS')

  return Array.isArray(config)&&config.some(g=>g&&g.store===actor.storeId&&g.user===actor.id&&Array.isArray(g.permissions)&&g.permissions.includes(perm))
}
/**
 * May see amounts of a shift opened by someone else through the current-shift reads (register occupied, payment policy).
 * Roles with any `finance` action keep what they always saw; a seller or a cashier only learns that it is taken.
 */
export function seesForeignShift(actor:Actor):boolean {
  return !actor.rbac||actor.rbac.isOwner||(actor.rbac.permissions.finance?.length??0)>0
}
export function sessionActor(context:GraphQLContext):Actor {
  const storeId=new ContextValidator(context).validateUserSession()

  requireRule(typeof storeId==='string'&&/^[a-zA-Z0-9_-]{1,36}$/.test(storeId)&&!storeId.startsWith('tenant_'),'INVALID_TENANT','La sesión no identifica un comercio válido (usa idStore sin prefijo tenant_)')
  requireRule(typeof context.User?.id==='string'&&context.User.id.trim().length>0,'CASH_ACTOR_REQUIRED','No se pudo identificar el operador. Verifica la sesión autenticada.')
  const access=context.access

  return { storeId,id:id(context.User.id),...(access&&access.idStore===storeId?{ rbac:{ isOwner:access.isOwner,employeeId:access.eId,roleId:access.role?.idRole,permissions:access.permissions as Record<string,string[]> } }:{}) }
}
export function authorizedCash(context:GraphQLContext,perm:CashPermission):Actor {
  const actor=sessionActor(context)

  requireRule(cashEnabled(actor.storeId),'CASH_STORE_DISABLED','La gestión de caja no está habilitada para este comercio')
  requireRule(permission(actor,perm),'FORBIDDEN','No tienes permiso para esta operación de caja')

  return actor
}

/** Explicit development-only exception, independent of RBAC. */
export const allowSelfApproval = process.env.NODE_ENV !== 'production' && posEnv('CASH_ALLOW_SELF_APPROVAL') === 'true'
interface CashSocketParams {
  authorization?: string
  restaurant?: string
}

interface TokenClaims {
  sub?: string
  type?: string
  av?: unknown
  sid?: unknown
  tid?: unknown
}

export function authorizeCashSocket(
  params: unknown,
  requestedStore: string
): string {
  const connection = params as CashSocketParams | undefined
  const token = connection?.authorization
    ?.replace(/^Bearer\s+/i, '')
    .trim()

  if (!token) {
    throw new GraphQLError('Token no proporcionado', {
      extensions: {
        code: 'UNAUTHENTICATED'
      }
    })
  }

  let claims: TokenClaims

  try {
    claims = new JwtTokenService()
      .verify<TokenClaims>(token)
  } catch {
    throw new GraphQLError('Token inválido o expirado', {
      extensions: {
        code: 'UNAUTHENTICATED'
      }
    })
  }

  if (!claims?.sub || claims.type === 'refresh') {
    throw new GraphQLError('Token de acceso inválido', {
      extensions: {
        code: 'UNAUTHENTICATED'
      }
    })
  }

  if (
    !requestedStore ||
    !/^[a-zA-Z0-9_-]{1,36}$/.test(requestedStore) ||
    requestedStore.startsWith('tenant_') ||
    connection?.restaurant !== requestedStore
  ) {
    throw new GraphQLError('Comercio inválido', {
      extensions: {
        code: 'INVALID_TENANT'
      }
    })
  }

  return claims.sub
}

/**
 * Full authorization for the cash realtime socket, equivalent to an HTTP
 * request: valid token, current session version (password change / logout
 * everywhere), temporary-session binding and, above all, membership +
 * permission in `requestedStore`.
 *
 * authorizeCashSocket alone only proved "some valid token": any signed-in
 * account (an ex-employee, the owner of another store) could keep listening
 * to another store's cash events by sending its id.
 */
export async function authorizeCashSubscriber (
  params: unknown,
  requestedStore: string,
  /** Policy to enforce for the socket user (default: cash). Reused by other realtime streams. */
  policy = QUERY_POLICIES.cashManagementContext
): Promise<string> {
  return (await authorizeSubscriber(params, requestedStore, policy)).userId
}

/**
 * Same checks as authorizeCashSubscriber, also returning the membership the policy already
 * loaded (context.access), so per-event visibility needs no second membership lookup.
 */
export async function authorizeSubscriber (
  params: unknown,
  requestedStore: string,
  policy = QUERY_POLICIES.cashManagementContext
): Promise<{ userId: string; access: GraphQLContext['access'] }> {
  const claims = subscriberClaims(params, requestedStore)

  return await authorizeClaims(claims, requestedStore, policy)
}

/**
 * Full check when subscribing, plus `recheck` for every later event: session version, temporary session and
 * membership + permission, everything except the token expiry. The socket keeps its connect-time token (15 min), and
 * clients of these streams do not resubscribe by themselves: expiring there would silence them for good.
 */
export async function authorizeSubscription (
  params: unknown,
  requestedStore: string,
  policy = QUERY_POLICIES.cashManagementContext
): Promise<{ userId: string; recheck: () => Promise<unknown> }> {
  const claims = subscriberClaims(params, requestedStore)
  const { userId } = await authorizeClaims(claims, requestedStore, policy)

  return { userId, recheck: async () => await authorizeClaims(claims, requestedStore, policy) }
}

/** Claims of the socket token, once valid for `requestedStore` (signature, expiry, type and tenant). */
function subscriberClaims (params: unknown, requestedStore: string): TokenClaims & { sub: string } {
  const sub = authorizeCashSocket(params, requestedStore)
  const connection = params as CashSocketParams | undefined
  const token = connection?.authorization?.replace(/^Bearer\s+/i, '').trim() ?? ''

  return { ...new JwtTokenService().verify<TokenClaims>(token), sub }
}

async function authorizeClaims (claims: TokenClaims & { sub: string }, requestedStore: string, policy: Parameters<typeof enforcePolicy>[0]): Promise<{ userId: string; access: GraphQLContext['access'] }> {
  const userId = claims.sub
  const denied = (message: string, code = 'FORBIDDEN'): never => {
    throw new GraphQLError(message, { extensions: { code } })
  }

  if (tokenAuthVersion(claims) !== await currentAuthVersion(userId)) {
    denied('Session revoked', 'UNAUTHENTICATED')
  }

  if (claims.sid !== undefined) {
    const check = await checkTemporarySession(claims)

    if (!check.ok) denied('Session revoked', 'UNAUTHENTICATED')
    if (check.ok && check.session.idStore !== requestedStore) {
      denied('Esta sesión temporal solo es válida en su comercio.', 'TENANT_ACCESS_DENIED')
    }
  }

  const context = {
    User: { id: userId },
    restaurant: requestedStore
  } as GraphQLContext

  await enforcePolicy(policy, context)

  return { userId, access: context.access ?? null }
}
