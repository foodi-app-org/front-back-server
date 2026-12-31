import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { fullPermissions, normalizePermissionMap } from '../../../../../../../shared/infrastructure/authorization/permission-catalog'
import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import {
 CASHIER_DESCRIPTION, CASHIER_PERMISSIONS, CASHIER_ROLE
} from '../../../../../domain/cashier-role'
import { ROLE_MODEL } from '../../models/sequelize-roles.model'

/**
 * The catalog gained the `cash` view (own cash shift, without accounting).
 * 1. SUPERADMIN receives the whole catalog again. No other role is touched: `finance` still works cash as before.
 * 2. Every store gets the predefined cashier role once. A role with that name, in any state or case, belongs to the
 *    store and is left as it is.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${ROLE_MODEL}"` : `"${schemaName}.${ROLE_MODEL}"`
  const roles = await sequelize.query<{ idRole: string; name: string; priority: number | null; permissions: unknown }>(
    `SELECT "idRole","name","priority","permissions" FROM ${table}`, { type: QueryTypes.SELECT })
  const named = (name: string) => roles.find(role => String(role.name).trim().toUpperCase() === name)
  const superadmin = named('SUPERADMIN')

  if (superadmin) {
    const merged = { ...normalizePermissionMap(superadmin.permissions), ...fullPermissions() }

    await queryInterface.bulkUpdate(
      { tableName: ROLE_MODEL, schema: schemaName },
      { permissions: JSON.stringify(merged), updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
      { idRole: superadmin.idRole }
    )
  }

  if (named(CASHIER_ROLE)) return
  const now = new Date()

  await queryInterface.bulkInsert({ tableName: ROLE_MODEL, schema: schemaName }, [{
    idRole: uuidv4(),
    idStore: removeTenantPrefix(schemaName),
    priority: Math.max(1, ...roles.map(role => Number(role.priority) || 0)) + 1,
    name: CASHIER_ROLE,
    description: CASHIER_DESCRIPTION,
    state: 1,
    permissions: JSON.stringify(CASHIER_PERMISSIONS),
    createdAt: now,
    updatedAt: now
  }])
}

export const down = async (): Promise<void> => {
  // The role may already be assigned to employees: it is not removed automatically.
}
