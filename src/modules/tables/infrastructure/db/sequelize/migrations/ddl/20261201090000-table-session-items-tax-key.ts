import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * TBL-2: fiscal category of the product when a tab line was added (`taxCode|INCLUDED|ADDED`).
 * Settling the tab compares it with the current catalog (like the price). Additive, per tenant,
 * idempotent and nullable without backfill: lines added before it are not compared.
 * Missing table → no-op is safe: the table is born in 20261130011000-create-table-sessions, which
 * already declares `taxKey`, so a tenant whose table is created after this runs still gets the column.
 */
const TABLE = 'table_session_items'
const COLUMN = 'taxKey'

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch (error) {
    if (missingTable(error)) return null
    throw error
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: TABLE, schema: schemaName }
  const columns = await describe(qi, table)
  if (columns && !(COLUMN in columns)) await qi.addColumn(table, COLUMN, { type: DataTypes.STRING(64), allowNull: true })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: TABLE, schema: schemaName }
  const columns = await describe(qi, table)
  if (columns && COLUMN in columns) await qi.removeColumn(table, COLUMN)
}
