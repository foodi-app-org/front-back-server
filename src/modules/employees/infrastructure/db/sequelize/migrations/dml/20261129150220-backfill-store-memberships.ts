import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import { EMPLOYEE_TABLE, EmployeeStatus } from '../../models/sequelize-employee.model'
import { STORE_MEMBERSHIP_TABLE } from '../../models/sequelize-store-membership.model'

/**
 * Rebuilds the public user → store index from this tenant's ACTIVE
 * employees (memberships accepted while the index table was misplaced).
 * Authorization never depends on this index; it only powers "my stores".
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return

  const sequelize = queryInterface.sequelize
  const postgres = sequelize.getDialect() === 'postgres'
  const tenantTable = postgres ? `"${schemaName}"."${EMPLOYEE_TABLE}"` : `"${schemaName}.${EMPLOYEE_TABLE}"`
  const indexTable = postgres ? `"public"."${STORE_MEMBERSHIP_TABLE}"` : `"public.${STORE_MEMBERSHIP_TABLE}"`
  const idStore = removeTenantPrefix(schemaName)
  let rows: Array<{ eId: string, idUser: string }> = []

  try {
    rows = await sequelize.query<{ eId: string, idUser: string }>(
      `SELECT "eId", "idUser" FROM ${tenantTable} WHERE "status" = :status AND "idUser" IS NOT NULL`,
      { type: QueryTypes.SELECT, replacements: { status: EmployeeStatus.ACTIVE } }
    )
  } catch {
    return
  }

  for (const row of rows) {
    try {
      const [existing] = await sequelize.query<{ id: string }>(
        `SELECT "id" FROM ${indexTable} WHERE "userId" = :userId AND "idStore" = :idStore LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { userId: row.idUser, idStore } }
      )

      if (existing) continue

      await sequelize.query(
        `INSERT INTO ${indexTable} ("id","userId","idStore","eId","status","createdAt","updatedAt")
         VALUES (:id, :userId, :idStore, :eId, :status, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        { replacements: { id: uuidv4(), userId: row.idUser, idStore, eId: row.eId, status: EmployeeStatus.ACTIVE } }
      )
    } catch {
      // Index table not available yet: the next boot retries via the service.
    }
  }
}

export const down = async (): Promise<void> => {
  // Index backfill, nothing to roll back.
}
