import { DataTypes, QueryInterface } from 'sequelize'

import { PASSWORD_RESET_TABLE } from '../../../models/sequelize-auth-security.models'

/**
 * Reset tokens remember whether issuing them proved the e-mail: a token
 * issued after a WhatsApp code changes the password but must not mark the
 * e-mail as verified. Existing tokens were all sent by e-mail (true).
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: PASSWORD_RESET_TABLE, schema: schemaName }

  let columns: Record<string, unknown>
  try {
    columns = await queryInterface.describeTable(table)
  } catch {
    return
  }

  if (!('provesEmail' in columns)) {
    await queryInterface.addColumn(table, 'provesEmail', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true })
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.removeColumn({ tableName: PASSWORD_RESET_TABLE, schema: schemaName }, 'provesEmail').catch(() => undefined)
}
