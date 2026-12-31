import { EmployeeStatus, SequelizeEmployeeModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { type StoreMembership, SUPERADMIN_ROLE } from '@shared/infrastructure/authorization/access-resolver'
import { normalizePermissionMap } from '@shared/infrastructure/authorization/permission-catalog'
import { isMissingTable } from '@shared/infrastructure/db/sequelize/missing-table'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

export interface TableAssignee { userId: string; name: string | null }

/** Who may handle a tab: the owner or a member whose role reads tables (otherwise they could not operate it). */
export const canHandleTables = (member: Pick<StoreMembership, 'isOwner' | 'permissions'> | null): boolean =>
  member !== null && (member.isOwner || (member.permissions.tables ?? []).includes('read'))

/**
 * Candidates to take over a tab: owner + ACTIVE employees with an active, non-SUPERADMIN role that
 * reads tables. Same rules as resolveMembership (+ canHandleTables), read in bulk. Names only (no email/phone).
 */
export const listTableAssignees = async (idStore: string): Promise<TableAssignee[]> => {
  const store = await models.Store.schema('public').findOne({ attributes: ['id'], where: { idStore }, raw: true }) as { id: string | null } | null

  if (!store) return []
  const tenant = getTenantName(idStore)
  let employees: Array<{ idUser: string | null; idRole: string | null; status: string; eState: number | string }> = []
  let roles: Array<{ idRole: string; name: string; permissions: unknown }> = []

  try {
    employees = await SequelizeEmployeeModel.schema(tenant).findAll({
      attributes: ['idUser', 'idRole', 'status', 'eState'], where: { idStore, status: EmployeeStatus.ACTIVE }, raw: true
    }) as unknown as typeof employees
    roles = await models.Role.schema(tenant).findAll({ attributes: ['idRole', 'name', 'permissions'], where: { state: 1 }, raw: true }) as unknown as typeof roles
  } catch (error) {
    // Tenant without employees/roles tables yet (pending migrations): only the owner.
    if (!isMissingTable(error)) throw error
  }

  const readsTables = new Set(roles
    .filter(role => role.name.trim().toUpperCase() !== SUPERADMIN_ROLE)
    .filter(role => canHandleTables({ isOwner: false, permissions: normalizePermissionMap(role.permissions) }))
    .map(role => role.idRole))
  const ids = new Set<string>()

  if (store.id) ids.add(String(store.id))
  for (const employee of employees) {
    if (employee.idUser && Number(employee.eState) === 1 && employee.idRole && readsTables.has(employee.idRole)) ids.add(String(employee.idUser))
  }
  if (ids.size === 0) return []

  const users = await models.User.schema('public').findAll({ attributes: ['id', 'name'], where: { id: [...ids] }, raw: true }) as unknown as Array<{ id: string; name: string | null }>
  const names = new Map(users.map(user => [String(user.id), typeof user.name === 'string' && user.name.trim() !== '' ? user.name.trim() : null]))

  return [...ids]
    .map(userId => ({ userId, name: names.get(userId) ?? null }))
    .sort((a, b) => (a.name ?? '￿').localeCompare(b.name ?? '￿', 'es'))
}
