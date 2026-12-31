import { QueryInterface } from 'sequelize'

import { ACCOUNT_LINK_TABLE, accountLinkColumns } from '../../../models/sequelize-account-link.model'

/** Accounts proven to belong to the same person (store switcher across accounts). */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: ACCOUNT_LINK_TABLE, schema: schemaName }

  try {
    await queryInterface.describeTable(table)

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable(table, accountLinkColumns)
  await queryInterface.addIndex(table, ['userA', 'userB'], { unique: true, name: 'account_links_pair_unique' })
  await queryInterface.addIndex(table, ['userB'], { name: 'account_links_user_b' })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: ACCOUNT_LINK_TABLE, schema: schemaName })
}
