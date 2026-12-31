import { type QueryInterface, QueryTypes } from 'sequelize'

import { ORDER_STATUS_TYPE_MODEL } from '../../models/sequelize-status_orders_types.model'

/**
 * Order of a board column (`boardSort`): MANUAL (the position people give each card; unplaced
 * cards by date) or DATE (always newest first, cards cannot be reordered). NULL = MANUAL, so
 * existing stores keep today's behaviour. New tenants get it from the model's createTable.
 * Tenant-scoped and idempotent.
 */
const COLUMN = 'boardSort'

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() === 'sqlite') {
    const table = `${schemaName}.${ORDER_STATUS_TYPE_MODEL}`
    const columns = await db.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:table)', { type: QueryTypes.SELECT, replacements: { table } })

    if (!columns.some(c => c.name === COLUMN)) await db.query(`ALTER TABLE "${table}" ADD COLUMN "${COLUMN}" VARCHAR(10)`)

    return
  }
  await db.query(`ALTER TABLE "${schemaName}"."${ORDER_STATUS_TYPE_MODEL}" ADD COLUMN IF NOT EXISTS "${COLUMN}" VARCHAR(10)`)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  // The column stays (SQLite cannot drop it without rebuilding the table); NULL = MANUAL.
  const table = qi.sequelize.getDialect() === 'sqlite' ? `"${schemaName}.${ORDER_STATUS_TYPE_MODEL}"` : `"${schemaName}"."${ORDER_STATUS_TYPE_MODEL}"`

  await qi.sequelize.query(`UPDATE ${table} SET "${COLUMN}" = NULL WHERE "${COLUMN}" IS NOT NULL`)
}
