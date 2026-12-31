import { QueryInterface } from 'sequelize'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Repairs DATE columns of the menu tables written as epoch integers by a
 * bulkUpdate on SQLite (Sequelize then fails reading them with
 * "date.includes is not a function" and the menu loses its submodules).
 * Converts them to Sequelize's SQLite text format. No-op on Postgres.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const sequelize = queryInterface.sequelize

  if (schemaName === 'public' || sequelize.getDialect() !== 'sqlite') return

  for (const tableName of [MODULES_MODEL, SUB_MODULES_MODEL]) {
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
