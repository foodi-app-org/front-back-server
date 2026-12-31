import { QueryInterface } from 'sequelize'

import { RATE_LIMIT_HIT_TABLE, rateLimitHitColumns } from '../../../models/sequelize-rate-limit-hit.model'

/** Persistent, shared rate-limit attempts (survive restarts, shared by instances). */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: RATE_LIMIT_HIT_TABLE, schema: schemaName }

  try {
    await queryInterface.describeTable(table)

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable(table, rateLimitHitColumns)
  await queryInterface.addIndex(table, ['key', 'at'], { name: 'rate_limit_hits_key_at' })
  await queryInterface.addIndex(table, ['at'], { name: 'rate_limit_hits_at' })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: RATE_LIMIT_HIT_TABLE, schema: schemaName })
}
