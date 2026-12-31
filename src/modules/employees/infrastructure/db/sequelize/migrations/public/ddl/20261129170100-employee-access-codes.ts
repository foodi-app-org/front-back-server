import { QueryInterface } from 'sequelize'

import {
  EMPLOYEE_ACCESS_CODE_TABLE,
  employeeAccessCodeColumns
} from '../../../models/sequelize-employee-access.model'

/** employee_access_codes: temporary access QR (hash only, single use). */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  try {
    await queryInterface.describeTable({ tableName: EMPLOYEE_ACCESS_CODE_TABLE, schema: schemaName })

    return
  } catch {
    // missing: create below
  }
  const table = { tableName: EMPLOYEE_ACCESS_CODE_TABLE, schema: schemaName }

  await queryInterface.createTable(table, employeeAccessCodeColumns)
  await queryInterface.addIndex(table, ['idStore', 'eId', 'status'], { name: 'employee_access_codes_employee_idx' })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: EMPLOYEE_ACCESS_CODE_TABLE, schema: schemaName })
}
