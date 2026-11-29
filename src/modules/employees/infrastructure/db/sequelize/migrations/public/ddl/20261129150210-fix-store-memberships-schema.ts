import { QueryInterface } from 'sequelize'

import { STORE_MEMBERSHIP_TABLE, storeMembershipColumns } from '../../../models/sequelize-store-membership.model'

/**
 * Repairs installations where the previous migration created the index
 * table without schema. On SQLite that produced "store_memberships" while
 * the model reads "public.store_memberships". Creates the right table,
 * copies existing rows and drops the misplaced one. No-op on Postgres.
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const sequelize = queryInterface.sequelize
  const table = { tableName: STORE_MEMBERSHIP_TABLE, schema: schemaName }

  let exists = true
  try {
    await queryInterface.describeTable(table)
  } catch {
    exists = false
  }

  if (!exists) {
    await queryInterface.createTable(table, storeMembershipColumns)
    await queryInterface.addIndex(table, ['userId', 'idStore'], {
      unique: true,
      name: 'store_memberships_user_store_unique_v2'
    })
  }

  if (sequelize.getDialect() !== 'sqlite') return

  const [legacy] = await sequelize.query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${STORE_MEMBERSHIP_TABLE}'`
  ) as [Array<{ name: string }>, unknown]

  if (legacy.length === 0) return

  await sequelize.query(
    `INSERT OR IGNORE INTO "${schemaName}.${STORE_MEMBERSHIP_TABLE}"
       ("id","userId","idStore","eId","status","createdAt","updatedAt")
     SELECT "id","userId","idStore","eId","status","createdAt","updatedAt" FROM "${STORE_MEMBERSHIP_TABLE}"`
  )
  await sequelize.query(`DROP TABLE "${STORE_MEMBERSHIP_TABLE}"`)
}

export const down = async (): Promise<void> => {
  // Data repair, nothing to roll back.
}
