import type { QueryInterface } from 'sequelize'

import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

/**
 * MON-8/PAY-2: `tip`, `valueDelivery` and `change` were INTEGER, so Postgres rounded cents
 * (5000.50 → 5001). Widened to NUMERIC(14,2) per tenant, idempotent and lossless (`USING ::numeric`).
 * - Postgres: ALTER COLUMN … TYPE NUMERIC(14,2) only for columns not already NUMERIC.
 * - SQLite: no-op. INTEGER affinity keeps a non-integral value as REAL (5000.5 is not truncated)
 *   and changing the declared type requires rebuilding the table, which would drop the UNIQUE
 *   index on pCodeRef (sale idempotency). The model and validator now accept cents in both.
 * `down` is a no-op: narrowing back to INTEGER would round persisted cents.
 * Missing table → no-op is safe: the table is born in 20250807161333-status-orders-store from the
 * model columns (`columnsStatusOrdersStore`), which now declare DECIMAL(14,2).
 * Operations: ALTER TYPE rewrites the table under an ACCESS EXCLUSIVE lock (maintenance window on
 * large tenants). No view depends on these columns (no CREATE VIEW in the migrations).
 */
export const MONEY_COLUMNS = ['tip', 'valueDelivery', 'change'] as const

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public' || qi.sequelize.getDialect() !== 'postgres') return
  let columns: Record<string, { type?: unknown }>

  try {
    columns = await qi.describeTable({ tableName: STATUS_ORDER_MODEL, schema: schemaName }) as Record<string, { type?: unknown }>
  } catch (error) {
    if (missingTable(error)) return
    throw error
  }
  const pending = MONEY_COLUMNS.filter(column => column in columns && !/NUMERIC|DECIMAL/i.test(String(columns[column].type ?? '')))

  if (pending.length === 0) return
  const alters = pending.map(column => `ALTER COLUMN "${column}" TYPE NUMERIC(14,2) USING "${column}"::numeric(14,2)`).join(', ')

  await qi.sequelize.query(`ALTER TABLE "${schemaName}"."${STATUS_ORDER_MODEL}" ${alters}`)
}

export async function down (): Promise<void> {
  // Intentionally irreversible: narrowing to INTEGER would round persisted cents.
}
