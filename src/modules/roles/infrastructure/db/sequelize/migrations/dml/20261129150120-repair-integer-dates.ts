import { QueryInterface } from 'sequelize'

import { EMPLOYEE_TABLE } from '../../../../../../employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { ROLE_MODEL } from '../../models/sequelize-roles.model'

/**
 * Repairs DATE columns written as epoch integers by a previous bulkUpdate
 * on SQLite (Sequelize then fails reading them: "date.includes is not a
 * function"). Converts them to Sequelize's SQLite text format.
 * No-op on Postgres, where the column type prevents the issue.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const sequelize = queryInterface.sequelize

  if (schemaName === 'public' || sequelize.getDialect() !== 'sqlite') return

  for (const tableName of [ROLE_MODEL, EMPLOYEE_TABLE]) {
    for (const column of ['createdAt', 'updatedAt']) {
      try {
        await sequelize.query(
          `UPDATE "${schemaName}.${tableName}"
             SET "${column}" = strftime('%Y-%m-%d %H:%M:%f +00:00', "${column}" / 1000.0, 'unixepoch')
           WHERE typeof("${column}") IN ('integer', 'real')`
        )
      } catch {
        // Table or column missing in this tenant.
      }
    }
  }
}

export const down = async (): Promise<void> => {
  // Data repair, nothing to roll back.
}
