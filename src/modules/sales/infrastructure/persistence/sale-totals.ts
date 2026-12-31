import { sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'
import type { Sequelize } from 'sequelize'

import { SALE_INDEX_AMOUNT_COLUMNS, type SaleIndexAmount } from '../../../status_order/infrastructure/persistence/sale-index-amounts'

/**
 * All-time sale totals per sale status, maintained INSIDE the transaction that changes a sale or
 * a refund (SQLite triggers), so the total-sales KPI is one primary-key read whatever the history
 * size: no recomputation, no write and no history scan on the read path.
 *
 * Source of the money: sale_index carries each sale's amounts in integer minor units (grossMinor,
 * discountMinor, netMinor), written in the same INSERT that registers the sale and kept in step
 * with the header by a trigger of every sale partition (sale-history.partitions.ts, v3). The
 * counters move by difference:
 * - sale_index INSERT / DELETE: + / − the sale (and its completed refunds, normally none).
 * - sale_index UPDATE of the status or an amount: − the old row, + the new one; the completed
 *   refunds of the sale move with it to its new status.
 * - sale_refunds INSERT / UPDATE / DELETE: the COMPLETED amount enters or leaves the counter of
 *   the sale's current status.
 * A failed or rolled back write takes its counter change with it (same transaction); a retried
 * sale is rejected by the primary key before counting twice; SQLite has a single writer, so two
 * registers cannot interleave a counter update. reconcileSaleTotals re-derives the counters from
 * sale_index and sale_refunds and repairs any difference (it should never find one).
 *
 * Semantics (identical to the previous live computation, now in integer minor units):
 * gross = Σ totalProductsPrice, discount = Σ discountAmount (as stored), net = Σ COALESCE(netTotal,
 * totalProductsPrice), refunded = Σ amountMinor of COMPLETED refunds, per status of the sale.
 * SQLite only (triggers). Postgres and tenants without the counters compute the same figures live
 * (saleTotalsLive), with the same expressions.
 */
export const SALE_TOTALS = 'sale_totals'

const AMOUNTS: SaleIndexAmount[] = [...SALE_INDEX_AMOUNT_COLUMNS]
const COUNTERS = ['sales', ...AMOUNTS, 'refundedMinor'] as const

export interface SaleStatusTotals {
  idStatus: string
  sales: number
  grossMinor: bigint
  discountMinor: bigint
  netMinor: bigint
  refundedMinor: bigint
}

type ReadPort = { query: SqlPort['query'], table: (name: string) => string }

const big = (value: unknown): bigint => BigInt(String(value ?? 0).split('.')[0])
const unquote = (name: string): string => name.replace(/^["`]|["`]$/g, '')
const triggerPrefix = (table: string): string => `stt_${table.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

function toTotals (row: Record<string, unknown>): SaleStatusTotals {
  return {
    idStatus: String(row.idStatus),
    sales: Number(row.sales ?? 0),
    grossMinor: big(row.grossMinor),
    discountMinor: big(row.discountMinor),
    netMinor: big(row.netMinor),
    refundedMinor: big(row.refundedMinor)
  }
}

const installed = new Map<string, boolean>()

/** Whether the tenant has the counters (cached once found). */
export async function hasSaleTotals (port: ReadPort): Promise<boolean> {
  const name = unquote(port.table(SALE_TOTALS))

  if (installed.get(name)) return true
  try {
    const rows = await port.query('SELECT 1 AS "x" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name })

    if (rows.length) installed.set(name, true)

    return rows.length > 0
  } catch {
    return false
  }
}

/**
 * Counters of the statuses matching `where` (a condition on "idStatus", e.g. a subquery over the
 * status catalog): one read-only statement, so statuses and counters come from one snapshot.
 */
export async function readSaleTotalsWhere (port: ReadPort, where: string, params: Record<string, unknown> = {}): Promise<SaleStatusTotals[]> {
  const rows = await port.query<Record<string, unknown>>(
    `SELECT "idStatus", ${COUNTERS.map(c => `"${c}"`).join(', ')} FROM ${port.table(SALE_TOTALS)} WHERE ${where}`, params)

  return rows.map(toTotals)
}

/** Totals per status, read from the counters: one primary-key lookup per status. */
export async function readSaleTotals (port: ReadPort, statusIds: readonly string[]): Promise<SaleStatusTotals[]> {
  if (!statusIds.length) return []

  return await readSaleTotalsWhere(port, '"idStatus" IN (:statusIds)', { statusIds: [...statusIds] })
}

/**
 * The same figures computed from sale_index and sale_refunds (no counters): the reference for the
 * reconciliation and the read path where the counters do not exist. O(sales).
 */
export function saleTotalsLiveSql (index: string, refunds: string, where = '1 = 1'): string {
  return `
    SELECT x."idStatus" AS "idStatus", COUNT(*) AS "sales",
      ${AMOUNTS.map(a => `COALESCE(SUM(x."${a}"), 0) AS "${a}"`).join(', ')},
      COALESCE(SUM((SELECT COALESCE(SUM(r."amountMinor"), 0) FROM ${refunds} r
        WHERE r."saleId" = x."saleId" AND r."status" = 'COMPLETED')), 0) AS "refundedMinor"
    FROM ${index} x WHERE ${where}
    GROUP BY x."idStatus"`
}

/**
 * Adds the amount columns to sale_index, the counters table and the triggers. Idempotent. Does not
 * fill anything: rebuildSaleTotals does, in the same transaction (migration).
 */
export async function installSaleTotalsSchema (sql: SqlPort): Promise<void> {
  const index = sql.table('sale_index')
  const refunds = sql.table('sale_refunds')
  const totals = sql.table(SALE_TOTALS)
  const columns = new Set((await sql.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:table)', { table: unquote(index) })).map(c => c.name))

  for (const amount of AMOUNTS) {
    if (!columns.has(amount)) await sql.exec(`ALTER TABLE ${index} ADD COLUMN "${amount}" INTEGER NOT NULL DEFAULT 0`)
  }
  await sql.exec(`CREATE TABLE IF NOT EXISTS ${totals} (
    "idStatus" VARCHAR(36) NOT NULL PRIMARY KEY,
    ${COUNTERS.map(c => `"${c}" INTEGER NOT NULL DEFAULT 0`).join(',\n    ')}
  ) WITHOUT ROWID`)
  // Trigger lookups: completed refunds of a sale (sale_index status changes).
  await sql.exec(`CREATE INDEX IF NOT EXISTS "${triggerPrefix(refunds)}_sale" ON ${refunds} ("saleId", "status", "amountMinor")`)
}

/** Schema plus the triggers that move the counters on every write (installSaleTotalsSchema first). */
export async function installSaleTotals (sql: SqlPort): Promise<void> {
  await installSaleTotalsSchema(sql)
  const index = sql.table('sale_index')
  const refunds = sql.table('sale_refunds')
  const totals = sql.table(SALE_TOTALS)
  const prefix = triggerPrefix(index)
  const refundedOf = (row: 'NEW' | 'OLD'): string =>
    `(SELECT COALESCE(SUM(r."amountMinor"), 0) FROM ${refunds} r WHERE r."saleId" = ${row}."saleId" AND r."status" = 'COMPLETED')`
  const upsert = (values: string, from = ''): string =>
    `INSERT INTO ${totals} ("idStatus", ${COUNTERS.map(c => `"${c}"`).join(', ')}) ${values} ${from}
      ON CONFLICT ("idStatus") DO UPDATE SET ${COUNTERS.map(c => `"${c}" = "${c}" + excluded."${c}"`).join(', ')};`
  const saleDelta = (row: 'NEW' | 'OLD', sign: 1 | -1): string => upsert(
    `VALUES (${row}."idStatus", ${sign}, ${AMOUNTS.map(a => `${sign} * ${row}."${a}"`).join(', ')}, ${sign} * ${refundedOf(row)})`)
  const refundDelta = (row: 'NEW' | 'OLD', sign: 1 | -1): string => upsert(
    `SELECT x."idStatus", 0, ${AMOUNTS.map(() => '0').join(', ')}, ${sign} * ${row}."amountMinor"`,
    `FROM ${index} x WHERE x."saleId" = ${row}."saleId" AND ${row}."status" = 'COMPLETED'`)
  const changed = ['idStatus', 'saleId', ...AMOUNTS].map(c => `OLD."${c}" IS NOT NEW."${c}"`).join(' OR ')
  const rprefix = triggerPrefix(refunds)
  const triggers: Array<[string, string]> = [
    [`${prefix}_tins`, `AFTER INSERT ON ${index} BEGIN ${saleDelta('NEW', 1)} END`],
    [`${prefix}_tupd`, `AFTER UPDATE OF "idStatus", "saleId", ${AMOUNTS.map(a => `"${a}"`).join(', ')} ON ${index}
      WHEN ${changed} BEGIN ${saleDelta('OLD', -1)} ${saleDelta('NEW', 1)} END`],
    [`${prefix}_tdel`, `AFTER DELETE ON ${index} BEGIN ${saleDelta('OLD', -1)} END`],
    [`${rprefix}_tins`, `AFTER INSERT ON ${refunds} WHEN NEW."status" = 'COMPLETED' BEGIN ${refundDelta('NEW', 1)} END`],
    [`${rprefix}_tupd`, `AFTER UPDATE OF "status", "amountMinor", "saleId" ON ${refunds}
      WHEN OLD."status" = 'COMPLETED' OR NEW."status" = 'COMPLETED' BEGIN ${refundDelta('OLD', -1)} ${refundDelta('NEW', 1)} END`],
    [`${rprefix}_tdel`, `AFTER DELETE ON ${refunds} WHEN OLD."status" = 'COMPLETED' BEGIN ${refundDelta('OLD', -1)} END`]
  ]

  // Recreated on every install so a changed body always replaces the previous one.
  for (const [name, body] of triggers) {
    await sql.exec(`DROP TRIGGER IF EXISTS "${name}"`)
    await sql.exec(`CREATE TRIGGER "${name}" ${body}`)
  }
}

/**
 * Re-derives the counters from sale_index and sale_refunds and replaces them. Inside the caller's
 * write transaction (migration, repair): nothing commits in between, so the result is exact.
 */
export async function rebuildSaleTotals (sql: SqlPort): Promise<void> {
  const totals = sql.table(SALE_TOTALS)

  await sql.exec(`DELETE FROM ${totals}`)
  await sql.exec(`INSERT INTO ${totals} ("idStatus", ${COUNTERS.map(c => `"${c}"`).join(', ')})
    SELECT "idStatus", ${COUNTERS.map(c => `"${c}"`).join(', ')} FROM (${saleTotalsLiveSql(sql.table('sale_index'), sql.table('sale_refunds'))})`)
}

export interface SaleTotalsDifference { idStatus: string, column: string, counter: string, expected: string }

/**
 * Compares the counters with the totals derived from sale_index and sale_refunds in ONE statement
 * (one snapshot: a sale committed meanwhile is either in both or in neither). Read-only; in WAL
 * mode it never blocks a sale. Returns the differences (none expected).
 */
export async function compareSaleTotals (port: ReadPort): Promise<SaleTotalsDifference[]> {
  const live = saleTotalsLiveSql(port.table('sale_index'), port.table('sale_refunds'))
  const rows = await port.query<Record<string, unknown>>(`
    WITH e AS (${live}), c AS (SELECT * FROM ${port.table(SALE_TOTALS)}),
    k AS (SELECT "idStatus" FROM e UNION SELECT "idStatus" FROM c)
    SELECT k."idStatus" AS "idStatus",
      ${COUNTERS.map(col => `COALESCE(c."${col}", 0) AS "c_${col}", COALESCE(e."${col}", 0) AS "e_${col}"`).join(', ')}
    FROM k LEFT JOIN e ON e."idStatus" = k."idStatus" LEFT JOIN c ON c."idStatus" = k."idStatus"`)
  const differences: SaleTotalsDifference[] = []

  for (const row of rows) {
    for (const column of COUNTERS) {
      const counter = big(row[`c_${column}`]); const expected = big(row[`e_${column}`])

      if (counter !== expected) differences.push({ idStatus: String(row.idStatus), column, counter: String(counter), expected: String(expected) })
    }
  }

  return differences
}

export interface SaleTotalsReconciliation { checkedAt: string, durationMs: number, differences: SaleTotalsDifference[], repaired: boolean }

/**
 * Compares the counters with the rows on `reader` (its own read-only connection: the comparison
 * scans every sale and must not hold the shared connection or any write lock), then repairs on
 * `db`. The difference is measured in ONE snapshot (one statement); after it, every write moves
 * rows and counters together (triggers), so the drift stays the same: adding it to the counters
 * in a short write transaction leaves them exact, without recomputing under the lock. The next
 * run confirms it.
 */
export async function reconcileSaleTotals (db: Sequelize, idStore: string, reader: Sequelize = db): Promise<SaleTotalsReconciliation | null> {
  const port = sequelizeSqlPort(idStore, null, reader)

  if (!await hasSaleTotals(port)) return null
  const started = Date.now()
  const differences = await compareSaleTotals(port)

  if (differences.length) {
    const byStatus = new Map<string, Map<string, bigint>>()

    for (const d of differences) {
      const deltas = byStatus.get(d.idStatus) ?? new Map<string, bigint>()

      deltas.set(d.column, BigInt(d.expected) - BigInt(d.counter))
      byStatus.set(d.idStatus, deltas)
    }
    await db.transaction(async transaction => {
      const sql = sequelizeSqlPort(idStore, transaction, db)

      for (const [idStatus, deltas] of byStatus) {
        await sql.exec(`INSERT INTO ${sql.table(SALE_TOTALS)} ("idStatus", ${COUNTERS.map(c => `"${c}"`).join(', ')})
          VALUES (:idStatus, ${COUNTERS.map(c => `${deltas.get(c) ?? 0n}`).join(', ')})
          ON CONFLICT ("idStatus") DO UPDATE SET ${COUNTERS.map(c => `"${c}" = "${c}" + excluded."${c}"`).join(', ')}`, { idStatus })
      }
    })
  }

  return { checkedAt: new Date(started).toISOString(), durationMs: Date.now() - started, differences, repaired: differences.length > 0 }
}
