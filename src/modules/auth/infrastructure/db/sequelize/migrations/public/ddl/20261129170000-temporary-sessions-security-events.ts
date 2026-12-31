import { QueryInterface } from 'sequelize'

import {
  SECURITY_EVENT_TABLE,
  securityEventColumns,
  TEMPORARY_SESSION_TABLE,
  temporarySessionColumns
} from '../../../models/sequelize-session-audit.models'

const exists = async (queryInterface: QueryInterface, tableName: string, schema: string): Promise<boolean> => {
  try {
    await queryInterface.describeTable({ tableName, schema })

    return true
  } catch {
    return false
  }
}

/** temporary_sessions (store-bound short sessions) and security_events (audit). */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  if (!(await exists(queryInterface, TEMPORARY_SESSION_TABLE, schemaName))) {
    const table = { tableName: TEMPORARY_SESSION_TABLE, schema: schemaName }

    await queryInterface.createTable(table, temporarySessionColumns)
    await queryInterface.addIndex(table, ['userId', 'idStore'], { name: 'temporary_sessions_user_store_idx' })
    await queryInterface.addIndex(table, ['sourceId'], { name: 'temporary_sessions_source_idx' })
  }

  if (!(await exists(queryInterface, SECURITY_EVENT_TABLE, schemaName))) {
    const table = { tableName: SECURITY_EVENT_TABLE, schema: schemaName }

    await queryInterface.createTable(table, securityEventColumns)
    await queryInterface.addIndex(table, ['userId', 'createdAt'], { name: 'security_events_user_idx' })
    await queryInterface.addIndex(table, ['idStore', 'createdAt'], { name: 'security_events_store_idx' })
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: SECURITY_EVENT_TABLE, schema: schemaName })
  await queryInterface.dropTable({ tableName: TEMPORARY_SESSION_TABLE, schema: schemaName })
}
