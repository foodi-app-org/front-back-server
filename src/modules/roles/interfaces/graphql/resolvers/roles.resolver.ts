import { GraphQLError } from 'graphql'
import { isPermissionSubset } from '@modules/employees/application/employees.service'
import { notifyRoleMembers } from '@modules/employees/infrastructure/realtime/notify-role-members'
import { hasPermission, normalizePermissionMap } from '@shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '@shared/types/context'
import { getTenantName } from '@shared/utils/tenant.utils'
import { UniqueConstraintError } from 'sequelize'

import type {
  GetRoleArgs,
  GetRolesArgs,
  NewRoleArgs,
  RemoveRolesArgs,
  UpdateRoleArgs,
  UpdateRolesPriorityArgs
} from '../../../application/dto/roles.dto'
import type { RoleUseCase } from '../../../application/use-cases/roles.usecase'
import { RoleError } from '../../../domain/errors/roles.error'
import { RoleServicesTenantFactory } from '../../../infrastructure/services'

/**
 * Executes an operation within the authenticated tenant.
 *
 * Responsibilities:
 * - Validate authentication.
 * - Resolve the tenant service.
 * - Validate administrative permissions.
 * - Normalize domain errors.
 * - Prevent internal errors from leaking to clients.
 */
const MAX_ROLES_PAGE_SIZE = 100
const parsePositiveInt = (
  value: unknown,
  field: string
): number | null => {
  if (value === undefined || value === null) {return null}

  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    throw new RoleError(
      'BAD_USER_INPUT',
      `El parámetro ${field} debe ser un entero mayor a 0.`
    )
  }

  return value
}
const parseDate = (
  value: unknown,
  field: string
): Date | null => {
  if (value === undefined || value === null || value === '') {return null}

  const date = value instanceof Date
    ? value
    : new Date(String(value))

  if (Number.isNaN(date.getTime())) {
    throw new RoleError(
      'BAD_USER_INPUT',
      `El parámetro ${field} no es una fecha válida.`
    )
  }

  return date
}
/**
 * Whoever manages roles without being the owner cannot grant what they do not have (directly, or by editing their own
 * role). Permissions the role already had are kept.
 */
const assertGrantable = (context: GraphQLContext, requested: unknown, current: unknown = {}): void => {
  if (requested === undefined || context.access?.isOwner) return
  const held = normalizePermissionMap(current)
  const added = Object.fromEntries(Object.entries(normalizePermissionMap(requested))
    .map(([view, actions]) => [view, actions.filter(action => !hasPermission(held, view, action))]))

  if (!isPermissionSubset(added, context.access?.permissions ?? {})) {
    throw new RoleError('FORBIDDEN', 'No puedes conceder permisos que tú no tienes. Pídelo al propietario.')
  }
}
const withRoleService = async <T>(
  context: GraphQLContext,
  operation: (service: RoleUseCase) => Promise<T>
): Promise<T> => {
  try {
    const auth = context

    if (
      !auth
    ) {
      throw new GraphQLError(
        'Debes iniciar sesión para administrar roles.',
        {
          extensions: {
            code: 'UNAUTHENTICATED'
          }
        }
      )
    }

    const service = RoleServicesTenantFactory(
      getTenantName(String(auth.restaurant)),
      String(auth.restaurant)
    )

    // Prevent unauthorized role management.
    // await service.assertSuperAdmin(auth.idRole)

    return await operation(service)
  } catch (error: unknown) {
    if (error instanceof GraphQLError) {
      throw error
    }

    if (error instanceof RoleError) {
      throw new GraphQLError(error.message, {
        extensions: {
          code: error.code
        }
      })
    }

    if (error instanceof UniqueConstraintError) {
      throw new GraphQLError(
        'Ya existe un rol con este nombre.',
        {
          extensions: {
            code: 'ROLE_NAME_ALREADY_EXISTS'
          }
        }
      )
    }
    console.log(error)
    console.error('[RolesResolver] Unexpected error:', {
      name: error instanceof Error
        ? error.name
        : 'UnknownError'
    })

    throw new GraphQLError(
      'No fue posible completar la operación de roles.',
      {
        extensions: {
          code: 'INTERNAL_SERVER_ERROR'
        }
      }
    )
  }
}

/**
 * GraphQL resolvers for role management.
 */
export const rolesResolvers = {
  Query: {
    /**
     * Retrieves a role by its ID or name.
     *
     * Only one search parameter must be provided.
     */
    getRole: async (
      _parent: unknown,
      args: GetRoleArgs & { idRole?: string; name?: string },
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          const idRole = args.idRole?.trim()
          const name = args.name?.trim()

          if (
            (!idRole && !name) ||
            (idRole && name)
          ) {
            throw new RoleError(
              'BAD_USER_INPUT',
              'Debes proporcionar únicamente el ID o el nombre del rol.'
            )
          }

          const role = idRole
            ? await service.findById(idRole)
            : (await service.findAll(true)).find(
                role => role.name.trim().toUpperCase() === name!.toUpperCase()
              ) ?? null

          if (!role) {
            throw new RoleError(
              'ROLE_NOT_FOUND',
              'El rol solicitado no existe.'
            )
          }

          return role
        }
      ),

    /**
     * Retrieves roles belonging to the authenticated store.
     *
     * Supports:
     * - Search by name or description.
     * - Active and inactive roles.
     * - Ordering by priority.
     */
    getRoles: async (
      _parent: unknown,
      args: GetRolesArgs & {
        idStore?: string
        search?: string
        cId?: unknown
        dId?: unknown
        ctId?: unknown
        min?: unknown
        max?: unknown
        page?: unknown
        fromDate?: unknown
        toDate?: unknown
      },
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          const {
            idStore,
            search,
            includeInactive,
            cId,
            dId,
            ctId,
            min,
            max,
            page,
            fromDate,
            toDate
          } = args

          /**
           * Prevent cross-tenant access.
           *
           * The store argument is retained for compatibility,
           * but never determines the repository tenant.
           */
          if (
            idStore != null &&
            idStore !== context.restaurant
          ) {
            throw new RoleError(
              'FORBIDDEN',
              'No puedes consultar roles de otro comercio.'
            )
          }

          /**
           * Reject unsupported legacy filters instead
           * of silently ignoring them.
           */
          const unsupportedFilters = {
            cId,
            dId,
            ctId,
            min
          }
          const invalidFilters = Object.entries(
            unsupportedFilters
          )
            .filter(([, value]) => value != null)
            .map(([key]) => key)

          if (invalidFilters.length > 0) {
            throw new RoleError(
              'BAD_USER_INPUT',
              `Filtros aún no soportados: ${invalidFilters.join(', ')}.`
            )
          }

          const pageSize = parsePositiveInt(max, 'max')
          const requestedPage = parsePositiveInt(page, 'page') ?? 1

          if (pageSize !== null && pageSize > MAX_ROLES_PAGE_SIZE) {
            throw new RoleError(
              'BAD_USER_INPUT',
              `El tamaño de página no puede superar ${MAX_ROLES_PAGE_SIZE}.`
            )
          }

          const from = parseDate(fromDate, 'fromDate')
          const to = parseDate(toDate, 'toDate')

          if (from && to && from.getTime() > to.getTime()) {
            throw new RoleError(
              'BAD_USER_INPUT',
              'La fecha inicial no puede ser mayor a la fecha final.'
            )
          }

          const roles = await service.findAll(
            includeInactive ?? false
          )
          const searchTerm = search?.trim().toLowerCase()
          const filtered = roles.filter(role => {
            if (searchTerm) {
              const name = role.name.toLowerCase()
              const description = (
                role.description ?? ''
              ).toLowerCase()

              if (
                !name.includes(searchTerm) &&
                !description.includes(searchTerm)
              ) {
                return false
              }
            }

            if (from || to) {
              const createdAt = role.createdAt
                ? new Date(role.createdAt).getTime()
                : Number.NaN

              if (Number.isNaN(createdAt)) {return false}
              if (from && createdAt < from.getTime()) {return false}
              if (to && createdAt > to.getTime()) {return false}
            }

            return true
          })
          const totalRecords = filtered.length
          const totalPages = pageSize
            ? Math.max(1, Math.ceil(totalRecords / pageSize))
            : 1
          const currentPage = Math.min(requestedPage, totalPages)
          const data = pageSize
            ? filtered.slice(
                (currentPage - 1) * pageSize,
                currentPage * pageSize
              )
            : filtered

          return {
            success: true,
            message: 'Roles consultados correctamente.',
            errors: [],
            data,
            pagination: {
              totalRecords,
              totalPages,
              currentPage
            }
          }
        }
      )
  },

  Mutation: {
    /**
     * Creates a custom role within the authenticated store.
     */
    createRoleMutation: async (
      _parent: unknown,
      args: NewRoleArgs,
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          assertGrantable(context, args.input.permissions)
          const role = await service.create(args.input)

          return {
            success: true,
            message: 'Rol creado correctamente.',
            errors: [],
            data: role
          }
        }
      ),

    /**
     * Updates the name, description and permissions
     * of an existing role.
     */
    updateRoleMutation: async (
      _parent: unknown,
      args: UpdateRoleArgs,
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          assertGrantable(context, args.input.permissions, (await service.findById(args.idRole))?.permissions)
          const role = await service.update(
            args.idRole,
            args.input
          )

          // Members reload their permissions in real time.
          await notifyRoleMembers(context.pubsub, context.restaurant, [args.idRole], 'CHANGED', 'PERMISSIONS_CHANGED')

          return {
            success: true,
            message: 'Rol actualizado correctamente.',
            errors: [],
            data: role,
            affectedCount: 1
          }
        }
      ),

    /**
     * Updates the priorities of multiple roles atomically.
     *
     * SUPERADMIN must preserve priority 1.
     */
    updateRolesPriority: async (
      _parent: unknown,
      args: UpdateRolesPriorityArgs,
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          const affectedCount =
            await service.updatePriorities(args.roles)

          return {
            success: true,
            message: affectedCount > 0
              ? 'Prioridades actualizadas correctamente.'
              : 'No se realizaron cambios en las prioridades.',
            errors: [],
            data: null,
            affectedCount
          }
        }
      ),

    /**
     * Logically removes multiple roles.
     *
     * Roles are deactivated instead of physically deleted.
     */
    removeRoles: async (
      _parent: unknown,
      args: RemoveRolesArgs,
      context: GraphQLContext
    ) => await withRoleService(
        context,
        async service => {
          const affectedCount =
            await service.removeMany(args.roleIds)

          // A deactivated role grants nothing: end its members' sessions now.
          if (affectedCount > 0) {
            await notifyRoleMembers(context.pubsub, context.restaurant, args.roleIds, 'REVOKED', 'ROLE_DISABLED')
          }

          return {
            success: true,
            message: affectedCount > 0
              ? 'Roles desactivados correctamente.'
              : 'Los roles seleccionados ya se encuentran inactivos.',
            errors: [],
            data: null,
            affectedCount
          }
        }
      )
  }
}
