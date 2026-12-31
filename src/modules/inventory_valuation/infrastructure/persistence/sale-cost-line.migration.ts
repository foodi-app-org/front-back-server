import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { SALE_HISTORY_GROUP } from '@modules/status_order/infrastructure/persistence/sale-history.partitions'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'

import type { CostKind } from '../../application/sale-cost-store'
import { SALE_COST_LINE } from './sale-cost-line.partition'
import {
 type CostLineRow, costTableFor, insertCostLines
} from './sale-cost-line.writer'

/**
 * Moves the single table `sale_cost_lines` into the partitions of `sale_cost_line` (template v4), in
 * the caller's transaction (one per tenant):
 *  1. each row goes to the partition of its SALE: by `saleId` in `sale_index`, else by `saleRef` =
 *     `pCodeRef`; a row that cannot be located goes to the partition of its own `createdAt` and is
 *     counted and reported (`unlocated`);
 *  2. `recognizedAtMs`: sale rows = the sale's `createdAtMs`; returns (and unlocated rows) = their `createdAt`;
 *  3. before/after facts (rows, units, cost, unknown-cost rows per kind) are compared, the old table is
 *     dropped only after they match; any difference throws and the transaction rolls back.
 * Idempotent: with no `sale_cost_lines` there is nothing to move. Rows are copied as they were: no
 * category (history has none) and no recomputed cost. SQLite only.
 */
export interface SaleCostMove { moved: number, unlocated: number, partitions: Record<string, number> }

export class SaleCostMoveError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'SaleCostMoveError'
  }
}

const OLD = 'sale_cost_lines'
const BATCH = 2_000
// 'YYYY-MM-DD HH:MM:SS.SSS +00:00' as stored by Sequelize; same expression the sale views use for bound instants.
const msOfColumn = (column: string): string => `CAST(round((julianday(${column}) - 2440587.5) * 86400000) AS INTEGER)`

async function tableExists (sql: SqlPort, name: string): Promise<boolean> {
  const [row] = await sql.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name: sql.table(name).replace(/^"|"$/g, '') })

  return Number(row.n) > 0
}

const facts = (cost: string, kind: string, qty: string): string =>
  `${kind} || ':' || COUNT(*) || ':' || COALESCE(SUM(${qty}), 0) || ':' || COALESCE(SUM(${cost}), 0) || ':' || COALESCE(SUM(CASE WHEN ${cost} IS NULL THEN 1 ELSE 0 END), 0)`

async function oldFacts (sql: SqlPort): Promise<string[]> {
  return (await sql.query<{ v: string }>(`SELECT ${facts('"costMinor"', '"kind"', '"qty"')} AS "v" FROM ${sql.table(OLD)} GROUP BY "kind" ORDER BY "kind"`)).map(row => row.v)
}

async function partitionFacts (sql: SqlPort): Promise<string[]> {
  const tables = await partitionRouter.forRange(sql, SALE_COST_LINE, null, null)

  if (!tables.length) return []
  const union = tables.map(table => `SELECT "kind", "qty", "costMinor" FROM ${table}`).join(' UNION ALL ')

  return (await sql.query<{ v: string }>(`SELECT ${facts('"costMinor"', '"kind"', '"qty"')} AS "v" FROM (${union}) GROUP BY "kind" ORDER BY "kind"`)).map(row => row.v)
}

/** Sums two lists of per-kind facts ("KIND:rows:qty:cost:unknown"). */
function addFacts (a: readonly string[], b: readonly string[]): string[] {
  const out = new Map<string, number[]>()

  for (const line of [...a, ...b]) {
    const [kind, ...numbers] = line.split(':')
    const acc = out.get(kind) ?? numbers.map(() => 0)

    out.set(kind, acc.map((value, index) => value + Number(numbers[index])))
  }

  return [...out.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([kind, numbers]) => `${kind}:${numbers.join(':')}`)
}

export async function moveSaleCostLinesToPartitions (sql: SqlPort, now: Date = new Date()): Promise<SaleCostMove> {
  const result: SaleCostMove = { moved: 0, unlocated: 0, partitions: {} }

  if (sql.dialect === 'postgres') return result
  if (!await tableExists(sql, OLD)) return result

  const before = addFacts(await oldFacts(sql), await partitionFacts(sql))
  const index = sql.table('sale_index')
  const old = sql.table(OLD)
  let last = ''

  for (;;) {
    // Raw SQL: the old table has no sale date and the match against sale_index is one join, not a query per row.
    const rows = await sql.query<Record<string, unknown>>(`
      SELECT c."id" AS "id", c."saleRef" AS "saleRef", c."saleId" AS "saleId", c."kind" AS "kind", c."docRef" AS "docRef", c."unitType" AS "unitType", c."unitId" AS "unitId",
        c."sourceUnitId" AS "sourceUnitId", c."qty" AS "qty", CAST(c."costMinor" AS TEXT) AS "cost", c."costSource" AS "costSource", ${msOfColumn('c."createdAt"')} AS "createdMs",
        COALESCE(a."partitionKey", b."partitionKey") AS "partitionKey", COALESCE(a."createdAtMs", b."createdAtMs") AS "saleMs", COALESCE(a."saleId", b."saleId") AS "indexedSaleId"
      FROM ${old} c
      LEFT JOIN ${index} a ON a."saleId" = c."saleId"
      LEFT JOIN ${index} b ON c."saleId" IS NULL AND b."pCodeRef" = c."saleRef"
      WHERE c."id" > :last ORDER BY c."id" LIMIT ${BATCH}`, { last })

    if (!rows.length) break
    last = String(rows[rows.length - 1].id)
    const byKey = new Map<string, CostLineRow[]>()

    for (const row of rows) {
      const kind = row.kind as CostKind
      const createdAtMs = Number(row.createdMs)
      const located = row.partitionKey != null

      if (!located) result.unlocated++
      const key = located ? String(row.partitionKey) : await partitionRouter.keyFor(sql, SALE_HISTORY_GROUP, new Date(createdAtMs))
      const line: CostLineRow = {
        saleId: row.saleId != null ? String(row.saleId) : located ? String(row.indexedSaleId) : null, saleRef: String(row.saleRef), kind,
        docRef: row.docRef == null ? null : String(row.docRef), unitType: String(row.unitType), unitId: String(row.unitId),
        sourceUnitId: row.sourceUnitId == null ? null : String(row.sourceUnitId), categoryId: null, qty: Number(row.qty),
        costMinor: row.cost == null ? null : BigInt(String(row.cost)), costSource: String(row.costSource), createdAtMs,
        recognizedAtMs: kind === 'SALE' && located ? Number(row.saleMs) : createdAtMs
      }

      byKey.set(key, [...byKey.get(key) ?? [], line])
    }
    for (const [key, lines] of byKey) {
      await insertCostLines(sql, await costTableFor(sql, key, now), lines)
      result.partitions[key] = (result.partitions[key] ?? 0) + lines.length
    }
    result.moved += rows.length
  }

  const after = await partitionFacts(sql)

  if (JSON.stringify(after) !== JSON.stringify(before)) throw new SaleCostMoveError(`sale_cost_line: antes ${JSON.stringify(before)}, después ${JSON.stringify(after)}`)
  const [left] = await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${old}`)

  if (Number(left.n) !== result.moved) throw new SaleCostMoveError(`sale_cost_lines: ${left.n} filas, ${result.moved} movidas`)
  await sql.exec(`DROP TABLE ${old}`)

  return result
}
