import { EmployeeStatus,SequelizeEmployeeModel } from '../../../modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizeStoreMembershipModel } from '../../../modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model'
import { getTenantName } from '../../utils/tenant.utils'
import { isMissingTable } from '../db/sequelize/missing-table'
import { models } from '../db/sequelize/orm/models'
import {
 fullPermissions, normalizePermissionMap, type PermissionMap
} from './permission-catalog'

export const SUPERADMIN_ROLE = 'SUPERADMIN'

const STORE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,36}$/

export interface StoreMembership {
  idStore: string
  userId: string
  isOwner: boolean
  eId: string | null
  role: { idRole: string | null, name: string } | null
  permissions: PermissionMap
}

export const isValidStoreId = (value: unknown): value is string => typeof value === 'string' && STORE_ID_PATTERN.test(value) && !value.startsWith('tenant_')

/**
 * Resolves the effective membership of a user inside a store.
 *
 * - Owner (stores.id === userId): SUPERADMIN with the full catalog.
 * - Employee: ACTIVE row in the tenant `employees` table whose role is active.
 * - Anything else: null (deny by default).
 */
export const resolveMembership = async (
  userId: string,
  idStore: string
): Promise<StoreMembership | null> => {
  if (!userId || !isValidStoreId(idStore)) return null

  const store = await models.Store.schema('public').findOne({
    attributes: ['idStore', 'id'],
    where: { idStore },
    raw: true
  }) as { idStore: string, id: string | null } | null

  if (!store) return null

  const tenant = getTenantName(idStore)
  let employee: SequelizeEmployeeModel | null = null

  try {
    employee = await SequelizeEmployeeModel.schema(tenant).findOne({
      where: { idUser: userId, idStore },
      order: [['updatedAt', 'DESC']]
    })
  } catch (error) {
    // Tenant without employees table yet (pending migrations). Any other failure is not "no access": it propagates.
    if (!isMissingTable(error)) throw error
    employee = null
  }

  if (store.id && store.id === userId) {
    return {
      idStore,
      userId,
      isOwner: true,
      eId: employee?.eId ?? null,
      role: { idRole: employee?.idRole ?? null, name: SUPERADMIN_ROLE },
      permissions: fullPermissions()
    }
  }

  if (
    !employee ||
    employee.status !== EmployeeStatus.ACTIVE ||
    Number(employee.eState) !== 1 ||
    !employee.idRole
  ) {
    return null
  }

  const role = await models.Role.schema(tenant).findOne({
    where: { idRole: employee.idRole, state: 1 },
    raw: true
  }) as { idRole: string, name: string, permissions: unknown } | null

  if (!role) return null

  // SUPERADMIN is reserved for the owner; a stray assignment grants nothing.
  if (role.name.trim().toUpperCase() === SUPERADMIN_ROLE) return null

  return {
    idStore,
    userId,
    isOwner: false,
    eId: employee.eId,
    role: { idRole: role.idRole, name: role.name },
    permissions: normalizePermissionMap(role.permissions)
  }
}

/**
 * Per-request memoization keyed by the GraphQL context object.
 */
const cache = new WeakMap<object, Map<string, Promise<StoreMembership | null>>>()

export const getMembership = (
  context: object,
  userId: string,
  idStore: string
): Promise<StoreMembership | null> => {
  let entries = cache.get(context)

  if (!entries) {
    entries = new Map()
    cache.set(context, entries)
  }

  const key = `${userId}:${idStore}`
  let pending = entries.get(key)

  if (!pending) {
    pending = resolveMembership(userId, idStore)
    entries.set(key, pending)
  }

  return pending
}

/**
 * Stores the user can open (owner or ACTIVE employee).
 * The public index narrows the search; each candidate is re-validated
 * against its tenant so a stale index never grants access.
 */
interface UserStoreAccess {
  idStore: string
  storeName: string
  isOwner: boolean
  roleName: string | null
}

export const listUserStores = async (userId: string): Promise<UserStoreAccess[]> => {
  if (!userId) return []

  const owned = await models.Store.schema('public').findAll({
    attributes: ['idStore', 'storeName'],
    where: { id: userId },
    raw: true
  }) as Array<{ idStore: string, storeName: string }>
  const indexed = await SequelizeStoreMembershipModel.schema('public').findAll({
    attributes: ['idStore'],
    where: { userId, status: EmployeeStatus.ACTIVE },
    raw: true
  }).catch((error: unknown) => { if (isMissingTable(error)) return []; throw error }) as Array<{ idStore: string }>
  const result = new Map<string, UserStoreAccess>()

  for (const store of owned) {
    if (isValidStoreId(store.idStore)) {
      result.set(store.idStore, { idStore: store.idStore, storeName: store.storeName, isOwner: true, roleName: null })
    }
  }

  for (const { idStore } of indexed) {
    if (result.has(idStore) || !isValidStoreId(idStore)) continue

    const membership = await resolveMembership(userId, idStore)

    if (!membership) continue

    const store = await models.Store.schema('public').findOne({
      attributes: ['storeName'],
      where: { idStore },
      raw: true
    }) as { storeName: string } | null

    result.set(idStore, {
      idStore,
      storeName: store?.storeName ?? idStore,
      isOwner: membership.isOwner,
      roleName: membership.isOwner ? null : membership.role?.name ?? null
    })
  }

  return [...result.values()]
}

/**
 * Membership state of a user in a store, even when it grants nothing
 * (lets the client tell "suspended" apart from "never belonged").
 */
export const accessStatusOf = async (
  userId: string,
  idStore: string
): Promise<'OWNER' | 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'REVOKED' | 'NONE'> => {
  const store = await models.Store.schema('public').findOne({
    attributes: ['id'], where: { idStore }, raw: true
  }) as { id: string | null } | null

  if (!store) return 'NONE'
  if (store.id === userId) return 'OWNER'

  const employee = await SequelizeEmployeeModel.schema(getTenantName(idStore)).findOne({
    attributes: ['status', 'eState'],
    where: { idUser: userId, idStore },
    order: [['updatedAt', 'DESC']],
    raw: true
  }).catch((error: unknown) => { if (isMissingTable(error)) return null; throw error }) as { status: string, eState: number } | null

  if (!employee) return 'NONE'
  if (Number(employee.eState) !== 1) return 'REVOKED'

  const status = employee.status as 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'REVOKED'

  return ['ACTIVE', 'INVITED', 'SUSPENDED', 'REVOKED'].includes(status) ? status : 'NONE'
}
