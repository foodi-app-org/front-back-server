import { DataTypes, QueryInterface } from 'sequelize'

import { EMPLOYEE_ACCESS_CODE_TABLE } from '../../../models/sequelize-employee-access.model'

/**
 * employee_access_codes.challengeChannel: where the identity code was sent.
 * Only an EMAIL code proves the e-mail (first-password setup token).
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: EMPLOYEE_ACCESS_CODE_TABLE, schema: schemaName }

  let columns: Record<string, unknown>
  try {
    columns = await queryInterface.describeTable(table)
  } catch {
    return
  }

  if (!('challengeChannel' in columns)) {
    await queryInterface.addColumn(table, 'challengeChannel', { type: DataTypes.STRING(16), allowNull: true })
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.removeColumn({ tableName: EMPLOYEE_ACCESS_CODE_TABLE, schema: schemaName }, 'challengeChannel').catch(() => undefined)
}
