import { QueryInterface, QueryTypes } from 'sequelize'

import {
 fullPermissions, normalizePermissionMap, type PermissionMap
} from '../../../../../../../shared/infrastructure/authorization/permission-catalog'
import { ROLE_MODEL } from '../../models/sequelize-roles.model'

/**
 * The catalog gained the visibility scope `read_all` (tables / orders): without it an employee
 * only sees the tabs and waitlist orders they handle. To keep today's behaviour after the
 * deploy (nobody loses access to operate), every EXISTING role that could already read tables
 * or sales receives the matching `read_all`; the owner removes it per role in Roles. Roles
 * created afterwards start without it (secure by default). SUPERADMIN gets the whole catalog.
 */
const grants: ReadonlyArray<{ view: 'tables' | 'orders'; when: readonly string[] }> = [
  { view: 'tables', when: ['read'] },
  { view: 'orders', when: ['read', 'create'] }
]
const tableOf = (queryInterface: QueryInterface, schemaName: string): string =>
  queryInterface.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${ROLE_MODEL}"` : `"${schemaName}.${ROLE_MODEL}"`

/** Pure: permissions of an existing role after the grant (exported for tests). */
export const withReadAll = (raw: unknown, isSuperadmin: boolean): PermissionMap => {
  const current = normalizePermissionMap(raw)

  if (isSuperadmin) return { ...current, ...fullPermissions() }
  const next: PermissionMap = { ...current }

  for (const { view, when } of grants) {
    const actions = next[view] ?? []

    if (actions.some(action => when.includes(action)) && !actions.includes('read_all')) next[view] = [...actions, 'read_all']
  }

  return next
}

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const roles = await sequelize.query<{ idRole: string; name: string; permissions: unknown }>(
    `SELECT "idRole","name","permissions" FROM ${tableOf(queryInterface, schemaName)}`, { type: QueryTypes.SELECT })

  for (const role of roles) {
    const before = normalizePermissionMap(role.permissions)
    const after = withReadAll(role.permissions, String(role.name).trim().toUpperCase() === 'SUPERADMIN')

    if (JSON.stringify(before) === JSON.stringify(after)) continue
    await queryInterface.bulkUpdate(
      { tableName: ROLE_MODEL, schema: schemaName },
      { permissions: JSON.stringify(after), updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
      { idRole: role.idRole }
    )
  }
}

/** Removes `read_all` from non-SUPERADMIN roles (including any granted manually afterwards). */
export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const roles = await sequelize.query<{ idRole: string; name: string; permissions: unknown }>(
    `SELECT "idRole","name","permissions" FROM ${tableOf(queryInterface, schemaName)}`, { type: QueryTypes.SELECT })

  for (const role of roles) {
    if (String(role.name).trim().toUpperCase() === 'SUPERADMIN') continue
    const current = normalizePermissionMap(role.permissions)
    const next: PermissionMap = Object.fromEntries(Object.entries(current)
      .map(([view, actions]) => [view, actions.filter(action => action !== 'read_all')])
      .filter(([, actions]) => actions.length > 0))

    if (JSON.stringify(current) === JSON.stringify(next)) continue
    await queryInterface.bulkUpdate(
      { tableName: ROLE_MODEL, schema: schemaName },
      { permissions: JSON.stringify(next), updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
      { idRole: role.idRole }
    )
  }
}
