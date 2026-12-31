import { DataTypes, QueryInterface } from 'sequelize'

import { ACCOUNT_LINK_TABLE } from '../../../models/sequelize-account-link.model'

/**
 * Step-up for account switching: last fresh proof of each account of a link.
 * Fresh databases already get the columns from the table migration.
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: ACCOUNT_LINK_TABLE, schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await queryInterface.describeTable(table)
  } catch {
    return
  }

  for (const column of ['proofAtA', 'proofAtB']) {
    if (!(column in columns)) {
      await queryInterface.addColumn(table, column, { type: DataTypes.DATE, allowNull: true })
    }
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: ACCOUNT_LINK_TABLE, schema: schemaName }

  for (const column of ['proofAtA', 'proofAtB']) {
    await queryInterface.removeColumn(table, column).catch(() => undefined)
  }
}
