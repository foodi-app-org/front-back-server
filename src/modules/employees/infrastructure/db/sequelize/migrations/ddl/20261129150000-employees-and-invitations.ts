import { QueryInterface } from 'sequelize'

import {
  EMPLOYEE_INVITATION_TABLE,
  EMPLOYEE_TABLE,
  employeeColumns,
  invitationColumns
} from '../../models/sequelize-employee.model'

const tableExists = async (
  queryInterface: QueryInterface,
  schemaName: string,
  tableName: string
): Promise<Record<string, unknown> | null> => {
  try {
    return await queryInterface.describeTable({ tableName, schema: schemaName })
  } catch {
    return null
  }
}

/**
 * Creates `employees` on new tenants. On tenants that already have the legacy
 * table, only the columns required by the invitation flow are added, so legacy
 * rows (including the owner's SUPERADMIN membership) are preserved.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  const employees = await tableExists(queryInterface, schemaName, EMPLOYEE_TABLE)

  if (!employees) {
    await queryInterface.createTable({ tableName: EMPLOYEE_TABLE, schema: schemaName }, employeeColumns)
  } else {
    const optional = ['idUser', 'idRole', 'name', 'eEmail', 'ePhone', 'invitedBy', 'acceptedAt', 'lastAccessAt'] as const

    for (const column of optional) {
      if (!employees[column]) {
        await queryInterface.addColumn(
          { tableName: EMPLOYEE_TABLE, schema: schemaName },
          column,
          { ...employeeColumns[column], allowNull: true }
        )
      }
    }
  }

  if (!(await tableExists(queryInterface, schemaName, EMPLOYEE_INVITATION_TABLE))) {
    await queryInterface.createTable(
      { tableName: EMPLOYEE_INVITATION_TABLE, schema: schemaName },
      invitationColumns
    )
  }
}

export const down = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  await queryInterface.dropTable({ tableName: EMPLOYEE_INVITATION_TABLE, schema: schemaName })
}
