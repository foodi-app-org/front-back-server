import { DataTypes, QueryInterface } from 'sequelize'

import { ACCOUNT_LINK_TABLE } from '../../../models/sequelize-account-link.model'

/**
 * Account links expire (linkedAt + ACCOUNT_LINK_MAX_AGE_DAYS) and the linked
 * account is e-mailed when someone enters it (noticeAtA/B throttle the mails).
 * Existing links start their lifetime at their creation date.
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: ACCOUNT_LINK_TABLE, schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await queryInterface.describeTable(table)
  } catch {
    return
  }

  for (const column of ['linkedAt', 'noticeAtA', 'noticeAtB']) {
    if (!(column in columns)) {
      await queryInterface.addColumn(table, column, { type: DataTypes.DATE, allowNull: true })
    }
  }

  await queryInterface.bulkUpdate(table, { linkedAt: queryInterface.sequelize.col('createdAt') }, { linkedAt: null })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: ACCOUNT_LINK_TABLE, schema: schemaName }

  for (const column of ['linkedAt', 'noticeAtA', 'noticeAtB']) {
    await queryInterface.removeColumn(table, column).catch(() => undefined)
  }
}
