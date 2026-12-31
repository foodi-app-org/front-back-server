import { zonedMonthStartsMs } from '@shared/domain/zoned-calendar'

/**
 * Kardex totals per unit (product or extra) and 15-minute UTC slot, kept by triggers on
 * stock_history in the same transaction as each movement (SQLite). A product's monthly movements
 * are then a read of at most one row per slot of the year, whatever the number of movements
 * (416k movements: 13 s live → a few ms). Same classification as describeStockMovement:
 *  - RESTOCK with meta.reason = SALE_REFUND → refunds (|delta|); other RESTOCK → entries (|delta|);
 *  - DECREMENT / RESERVE → sales (|delta|); anything else → adjustments (signed);
 *  - net = Σ delta. Rows without a valid date go to slot -1: no monthly read includes them (the
 *    live path skipped them too), but Σ net per unit is the whole kardex (stock reconciliation).
 * Instants are stored in UTC text (Sequelize: "YYYY-MM-DD HH:MM:SS.sss +00:00" or ISO "…Z"); SQLite's
 * julianday() reads both, offset included.
 */
export interface KardexSqlPort {
  query: <T = Record<string, unknown>>(sql: string, params?: Record<string, unknown>) => Promise<T[]>
  exec: (sql: string, params?: Record<string, unknown>) => Promise<void>
  table: (name: string) => string
}

export const KARDEX_ROLLUP = 'stock_history_rollup'
const SLOT_MS = 15 * 60 * 1000
const MEASURES = ['entries', 'sales', 'refunds', 'adjustments', 'net'] as const

type Measure = typeof MEASURES[number]

export const UNDATED_SLOT = -1
const slotOf = (row: string): string =>
  `COALESCE(CAST(ROUND((julianday(${row}."createdAt") - 2440587.5) * 86400000) AS INTEGER) / ${SLOT_MS}, ${UNDATED_SLOT})`
const kindOf = (row: string): string => `CASE
    WHEN ${row}."type" = 'RESTOCK' AND json_valid(${row}."meta") AND json_extract(${row}."meta", '$.reason') = 'SALE_REFUND' THEN 'REFUND'
    WHEN ${row}."type" = 'RESTOCK' THEN 'ENTRY'
    WHEN ${row}."type" IN ('DECREMENT', 'RESERVE') THEN 'SALE'
    ELSE 'ADJUST' END`
const measureSql = (row: string, kind: string): Record<Measure, string> => ({
  entries: `CASE WHEN ${kind} = 'ENTRY' THEN ABS(${row}."delta") ELSE 0 END`,
  sales: `CASE WHEN ${kind} = 'SALE' THEN ABS(${row}."delta") ELSE 0 END`,
  refunds: `CASE WHEN ${kind} = 'REFUND' THEN ABS(${row}."delta") ELSE 0 END`,
  adjustments: `CASE WHEN ${kind} = 'ADJUST' THEN ${row}."delta" ELSE 0 END`,
  net: `${row}."delta"`
})
const prefixOf = (table: string): string => `skr_${table.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

/** One movement's contribution, signed, as an upsert (trigger body). */
function delta (rollup: string, row: 'NEW' | 'OLD', sign: 1 | -1): string {
  const kind = kindOf(row)
  const m = measureSql(row, kind)

  return `INSERT INTO ${rollup} ("pId", "slot", ${MEASURES.map(c => `"${c}"`).join(', ')})
    SELECT ${row}."pId", ${slotOf(row)}, ${MEASURES.map(c => `${sign} * (${m[c]})`).join(', ')} WHERE true
    ON CONFLICT ("pId", "slot") DO UPDATE SET ${MEASURES.map(c => `"${c}" = "${c}" + excluded."${c}"`).join(', ')};`
}

/** Creates the table and triggers (recreated every run) and rebuilds the totals. Run in one transaction. */
export async function installKardexRollup (sql: KardexSqlPort): Promise<void> {
  const history = sql.table('stock_history')
  const rollup = sql.table(KARDEX_ROLLUP)

  await sql.exec(`CREATE TABLE IF NOT EXISTS ${rollup} (
    "pId" VARCHAR(36) NOT NULL, "slot" INTEGER NOT NULL,
    ${MEASURES.map(c => `"${c}" INTEGER NOT NULL DEFAULT 0`).join(', ')},
    PRIMARY KEY ("pId", "slot")) WITHOUT ROWID`)
  const prefix = prefixOf(history)
  const triggers: Array<[string, string]> = [
    [`${prefix}_ins`, `AFTER INSERT ON ${history} BEGIN ${delta(rollup, 'NEW', 1)} END`],
    [`${prefix}_upd`, `AFTER UPDATE OF "pId", "delta", "type", "meta", "createdAt" ON ${history} BEGIN ${delta(rollup, 'OLD', -1)} ${delta(rollup, 'NEW', 1)} END`],
    [`${prefix}_del`, `AFTER DELETE ON ${history} BEGIN ${delta(rollup, 'OLD', -1)} END`]
  ]

  for (const [name, body] of triggers) {
    await sql.exec(`DROP TRIGGER IF EXISTS "${name}"`)
    await sql.exec(`CREATE TRIGGER "${name}" ${body}`)
  }
  await rebuildKardexRollup(sql)
}

/** The totals re-derived from stock_history (reference for the reconciliation). */
export function kardexRollupLiveSql (history: string): string {
  const kind = kindOf('h')
  const m = measureSql('h', kind)

  return `SELECT h."pId" AS "pId", ${slotOf('h')} AS "slot", ${MEASURES.map(c => `SUM(${m[c]}) AS "${c}"`).join(', ')}
    FROM ${history} h GROUP BY 1, 2`
}

export async function rebuildKardexRollup (sql: KardexSqlPort): Promise<void> {
  const rollup = sql.table(KARDEX_ROLLUP)

  await sql.exec(`DELETE FROM ${rollup}`)
  await sql.exec(`INSERT INTO ${rollup} ("pId", "slot", ${MEASURES.map(c => `"${c}"`).join(', ')})
    SELECT "pId", "slot", ${MEASURES.map(c => `"${c}"`).join(', ')} FROM (${kardexRollupLiveSql(sql.table('stock_history'))})`)
}

/** Rows (pId, slot) whose totals differ from the kardex: one read-only statement. */
export async function compareKardexRollup (sql: Pick<KardexSqlPort, 'query' | 'table'>, limit = 20): Promise<Array<Record<string, unknown>>> {
  const rollup = sql.table(KARDEX_ROLLUP)

  return await sql.query(`WITH e AS (${kardexRollupLiveSql(sql.table('stock_history'))})
    SELECT COALESCE(e."pId", r."pId") AS "pId", COALESCE(e."slot", r."slot") AS "slot" FROM e
      FULL OUTER JOIN ${rollup} r ON r."pId" = e."pId" AND r."slot" = e."slot"
    WHERE ${MEASURES.map(c => `COALESCE(e."${c}", 0) <> COALESCE(r."${c}", 0)`).join(' OR ')}
    LIMIT ${Math.trunc(limit)}`)
}

const installed = new Set<string>()

/** Whether the tenant has the rollup (SQLite; cached once found, false on other dialects). */
export async function hasKardexRollup (sql: Pick<KardexSqlPort, 'query' | 'table'>): Promise<boolean> {
  const name = sql.table(KARDEX_ROLLUP).replace(/^"|"$/g, '')

  if (installed.has(name)) return true
  try {
    const found = (await sql.query('SELECT 1 AS "x" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name })).length > 0

    if (found) installed.add(name)

    return found
  } catch {
    return false
  }
}

export interface KardexMonth { month: number, entries: number, sales: number, refunds: number, adjustments: number, net: number }

/**
 * Movements of a unit per month of `year` in `timeZone`, summed in SQL over its slots (one
 * primary-key range). Month starts are whole 15-minute slots in every real zone; null when a
 * boundary is not (a historical offset), so the caller computes it live.
 */
export async function kardexMonths (sql: Pick<KardexSqlPort, 'query' | 'table'>, unitId: string, year: number, timeZone: string): Promise<KardexMonth[] | null> {
  const starts = zonedMonthStartsMs(year, timeZone)

  if (starts.some(ms => ms % SLOT_MS !== 0)) return null
  const slots = starts.map(ms => ms / SLOT_MS)
  const month = `CASE ${slots.slice(1, 12).map((s, i) => `WHEN "slot" < ${s} THEN ${i + 1}`).join(' ')} ELSE 12 END`
  const rows = await sql.query<Record<string, unknown>>(`SELECT ${month} AS "month", ${MEASURES.map(c => `SUM("${c}") AS "${c}"`).join(', ')}
    FROM ${sql.table(KARDEX_ROLLUP)} WHERE "pId" = :unitId AND "slot" >= :from AND "slot" < :to GROUP BY 1`,
  { unitId, from: slots[0], to: slots[12] })
  const months: KardexMonth[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, entries: 0, sales: 0, refunds: 0, adjustments: 0, net: 0 }))

  for (const row of rows) {
    const bucket = months[Number(row.month) - 1]

    for (const c of MEASURES) bucket[c] = Number(row[c] ?? 0)
  }

  return months
}

/** Kardex balance per unit (Σ delta of every movement) from the rollup: a few rows per unit. */
export const kardexBalanceSql = (table: (name: string) => string): string =>
  `SELECT "pId", SUM("net") AS "kardex" FROM ${table(KARDEX_ROLLUP)} GROUP BY "pId"`
