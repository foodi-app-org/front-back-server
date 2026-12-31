import { type QueryInterface, QueryTypes } from 'sequelize'

/**
 * Manual position of a sale inside its board column (`boardRank`, see order-board-rank.ts).
 * NULL means "by date": the sale sorts by `createdAtMs * BOARD_RANK_SCALE`, so new orders keep
 * entering on top and only the orders a person placed carry a value. Nullable column, no index:
 * the board reads a column by its date range (board index) and sorts that range, like the amount
 * orders. Tenant-scoped and idempotent.
 */
const TABLE = 'sale_index'
const COLUMN = 'boardRank'

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() === 'sqlite') {
    const table = `${schemaName}.${TABLE}`
    const columns = await db.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:table)', { type: QueryTypes.SELECT, replacements: { table } })

    if (!columns.some(c => c.name === COLUMN)) await db.query(`ALTER TABLE "${table}" ADD COLUMN "${COLUMN}" INTEGER`)

    return
  }
  await db.query(`ALTER TABLE "${schemaName}"."${TABLE}" ADD COLUMN IF NOT EXISTS "${COLUMN}" BIGINT`)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  // The column stays (SQLite cannot drop it without rebuilding sale_index); NULL everywhere = date order.
  const table = qi.sequelize.getDialect() === 'sqlite' ? `"${schemaName}.${TABLE}"` : `"${schemaName}"."${TABLE}"`

  await qi.sequelize.query(`UPDATE ${table} SET "${COLUMN}" = NULL WHERE "${COLUMN}" IS NOT NULL`)
}
