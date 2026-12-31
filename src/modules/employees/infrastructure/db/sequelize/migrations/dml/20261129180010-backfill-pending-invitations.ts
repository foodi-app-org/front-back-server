import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import {
 EMPLOYEE_INVITATION_TABLE, EMPLOYEE_TABLE, EmployeeStatus, InvitationStatus
} from '../../models/sequelize-employee.model'
import { PENDING_INVITATION_TABLE } from '../../models/sequelize-pending-invitation.model'

/**
 * Indexes this tenant's still-usable invitations created before the public
 * `pending_invitations` index existed. Index only: acceptance re-validates.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return

  const sequelize = queryInterface.sequelize
  const postgres = sequelize.getDialect() === 'postgres'
  const q = (table: string, schema = schemaName): string => postgres ? `"${schema}"."${table}"` : `"${schema}.${table}"`
  const idStore = removeTenantPrefix(schemaName)
  let rows: Array<{ eId: string, eEmail: string, expiresAt: Date }> = []

  try {
    rows = await sequelize.query<{ eId: string, eEmail: string, expiresAt: Date }>(
      `SELECT e."eId", e."eEmail", MAX(i."expiresAt") AS "expiresAt"
         FROM ${q(EMPLOYEE_TABLE)} e
         JOIN ${q(EMPLOYEE_INVITATION_TABLE)} i ON i."eId" = e."eId"
        WHERE e."status" = :invited AND e."eState" > 0 AND e."eEmail" IS NOT NULL
          AND i."status" IN (:usable)
        GROUP BY e."eId", e."eEmail"`,
      {
        type: QueryTypes.SELECT,
        replacements: {
          invited: EmployeeStatus.INVITED,
          usable: [InvitationStatus.PENDING, InvitationStatus.SENT, InvitationStatus.FAILED]
        }
      }
    )
  } catch {
    return
  }

  const index = q(PENDING_INVITATION_TABLE, 'public')

  for (const row of rows) {
    try {
      const [existing] = await sequelize.query<{ id: string }>(
        `SELECT "id" FROM ${index} WHERE "idStore" = :idStore AND "eId" = :eId LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { idStore, eId: row.eId } }
      )

      if (existing) continue

      await sequelize.query(
        `INSERT INTO ${index} ("id","email","idStore","eId","expiresAt","createdAt","updatedAt")
         VALUES (:id, :email, :idStore, :eId, :expiresAt, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        { replacements: { id: uuidv4(), email: String(row.eEmail).trim().toLowerCase(), idStore, eId: row.eId, expiresAt: new Date(row.expiresAt) } }
      )
    } catch {
      // Index table not available yet: new invitations index themselves.
    }
  }
}

export const down = async (): Promise<void> => {
  // Index backfill, nothing to roll back.
}
