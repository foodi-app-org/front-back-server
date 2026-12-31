import { QueryInterface } from 'sequelize'

import { STORE_MEMBERSHIP_TABLE, storeMembershipColumns } from '../../../models/sequelize-store-membership.model'

/**
 * Public index of user → store memberships.
 * The table must live in the schema received by the runner ("public"): on
 * SQLite that becomes the "public.store_memberships" table used by the model.
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: STORE_MEMBERSHIP_TABLE, schema: schemaName }

  try {
    await queryInterface.describeTable(table)

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable(table, storeMembershipColumns)
  await queryInterface.addIndex(table, ['userId', 'idStore'], {
    unique: true,
    name: 'store_memberships_user_store_unique'
  })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: STORE_MEMBERSHIP_TABLE, schema: schemaName })
}
