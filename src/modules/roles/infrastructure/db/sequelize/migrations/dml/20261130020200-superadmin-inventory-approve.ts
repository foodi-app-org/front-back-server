import { QueryInterface, QueryTypes } from 'sequelize'

import { fullPermissions, normalizePermissionMap } from '../../../../../../../shared/infrastructure/authorization/permission-catalog'
import { ROLE_MODEL } from '../../models/sequelize-roles.model'

/**
 * The RBAC catalog gained inventory.approve (adjust below committed units). SUPERADMIN
 * receives the whole catalog again; other roles are left untouched (an admin
 * grants tables.* explicitly in Roles).
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${ROLE_MODEL}"` : `"${schemaName}.${ROLE_MODEL}"`
  const [superadmin] = await sequelize.query<{ idRole: string; permissions: unknown }>(
    `SELECT "idRole", "permissions" FROM ${table} WHERE "name" = 'SUPERADMIN' LIMIT 1`, { type: QueryTypes.SELECT })

  if (!superadmin) return
  const merged = { ...normalizePermissionMap(superadmin.permissions), ...fullPermissions() }

  await queryInterface.bulkUpdate(
    { tableName: ROLE_MODEL, schema: schemaName },
    { permissions: JSON.stringify(merged), updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
    { idRole: superadmin.idRole }
  )
}

export const down = async (): Promise<void> => {
  // Permission grant: nothing to roll back.
}
