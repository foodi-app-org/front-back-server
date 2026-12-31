import { partitionKeyOf, partitionRange } from '@shared/domain/partitioning/partition-key'
import type {
 PartitionRegistry, PartitionRouter, SqlPort
} from '@shared/infrastructure/persistence/partitioning'

import { SALE_HISTORY_GROUP } from './sale-history.partitions'

/**
 * Splits the sale history of a tenant by quarter (America/Bogota), in the caller's transaction:
 *
 *  1. Activates the QUARTER policy of the group from the start of the quarter of the oldest sale
 *     (or of the current quarter when there are none). From then on every new sale is written to
 *     the partition of its quarter (`sale_p_2026_q4`, …) and the single partition `ALL` only answers
 *     for instants before that start (a clock set back).
 *  2. Moves every sale already in `ALL` to the partition of its quarter with all its parts (lines,
 *     extras, optionals, sub-options, tax breakdown, board history), keeping the integer keys, so
 *     parent/child links stay exact. `sale_index` points each sale at its new partition.
 *  3. Verifies, per logical table, row count and money sums before and after; any difference throws
 *     and the caller's transaction rolls back.
 *
 * Idempotent: a group whose policy is already QUARTER is left alone. SQLite only (Local First).
 */
interface Child { logical: string, scope: (sale: string, saleNos: string) => string }

const ALL = 'ALL'
/** Rows of each table that belong to the sales whose numbers `saleNos` selects (from ALL). */
const TABLES: readonly Child[] = [
  { logical: 'sale', scope: (_all, saleNos) => `"saleNo" IN (${saleNos})` },
  { logical: 'sale_line', scope: (_all, saleNos) => `"saleNo" IN (${saleNos})` },
  { logical: 'sale_line_extra', scope: (all, saleNos) => `"lineNo" IN (SELECT "lineNo" FROM ${all.replace('{t}', 'sale_line')} WHERE "saleNo" IN (${saleNos}))` },
  { logical: 'sale_line_optional', scope: (all, saleNos) => `"lineNo" IN (SELECT "lineNo" FROM ${all.replace('{t}', 'sale_line')} WHERE "saleNo" IN (${saleNos}))` },
  {
    logical: 'sale_line_sub_optional',
    scope: (all, saleNos) => `"optionalNo" IN (SELECT "optionalNo" FROM ${all.replace('{t}', 'sale_line_optional')} WHERE "lineNo" IN (SELECT "lineNo" FROM ${all.replace('{t}', 'sale_line')} WHERE "saleNo" IN (${saleNos})))`
  },
  { logical: 'sale_tax', scope: (_all, saleNos) => `"saleNo" IN (${saleNos})` },
  { logical: 'sale_board_history', scope: (_all, saleNos) => `"saleNo" IN (${saleNos})` }
]
/** Count and money checked per logical table, as exact text computed by SQLite over every partition. */
const money = (expr: string): string => `printf('%.4f', COALESCE(SUM(${expr}), 0))`
const FACTS: Record<string, string> = {
  sale: `COUNT(*) || ':' || ${money('"netTotal"')} || ':' || ${money('"totalProductsPrice"')}`,
  sale_line: `COUNT(*) || ':' || ${money('"unitPrice" * "quantity"')} || ':' || ${money('"taxAmount"')}`,
  sale_line_extra: `COUNT(*) || ':' || ${money('"unitPrice" * "quantity"')}`,
  sale_line_optional: 'COUNT(*)',
  sale_line_sub_optional: 'COUNT(*)',
  sale_tax: `COUNT(*) || ':' || ${money('"base"')} || ':' || ${money('"tax"')}`,
  sale_board_history: 'COUNT(*)'
}

export interface QuarterSplit { activated: boolean, activeFrom: string, moved: Record<string, number> }

export class SaleHistoryQuarterError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'SaleHistoryQuarterError'
  }
}

async function facts (sql: SqlPort, router: PartitionRouter): Promise<Record<string, string>> {
  const out: Record<string, string> = {}

  for (const { logical } of TABLES) {
    const parts = await router.forRange(sql, logical, null, null)
    const rows = parts.map(table => `SELECT * FROM ${table}`).join(' UNION ALL ')

    out[logical] = String((await sql.query<{ v: string }>(`SELECT ${FACTS[logical]} AS "v" FROM (${rows})`))[0].v)
  }

  return out
}

const columnsOf = async (sql: SqlPort, physical: string): Promise<string[]> =>
  (await sql.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:t) ORDER BY "cid"', { t: physical.replace(/^"|"$/g, '') })).map(r => r.name)

export async function splitSaleHistoryByQuarter (sql: SqlPort, registry: PartitionRegistry, router: PartitionRouter, now: Date = new Date()): Promise<QuarterSplit> {
  if (sql.dialect === 'postgres') throw new SaleHistoryQuarterError('La partición trimestral de ventas solo está implementada para SQLite')
  const policy = await registry.policy(sql, SALE_HISTORY_GROUP)

  if (policy.granularity === 'QUARTER') return { activated: false, activeFrom: policy.activeFrom?.toISOString() ?? '', moved: {} }
  if (policy.granularity !== 'NONE') throw new SaleHistoryQuarterError(`El historial de ventas ya está partido por ${policy.granularity}`)

  const allSale = (await registry.find(sql, 'sale', ALL)) ? await router.forKey(sql, 'sale', ALL) : null
  const [oldest] = allSale ? await sql.query<{ ms: number | null }>(`SELECT MIN("createdAtMs") AS "ms" FROM ${allSale}`) : [{ ms: null }]
  const first = oldest?.ms != null ? new Date(Number(oldest.ms)) : now
  const activeFrom = partitionRange(partitionKeyOf(first, 'QUARTER')).start as Date
  const before = allSale ? await facts(sql, router) : null

  await registry.activate(sql, SALE_HISTORY_GROUP, 'QUARTER', activeFrom, now)
  const moved: Record<string, number> = {}

  if (!allSale || !before) return { activated: true, activeFrom: activeFrom.toISOString(), moved }

  const source: Record<string, string> = {}

  for (const { logical } of TABLES) source[logical] = String(await router.forKey(sql, logical, ALL))
  const allPattern = String(source.sale).replace(/sale_p_all"$/, '{t}_p_all"')
  const quarters = await sql.query<{ ms: number }>(`SELECT DISTINCT "createdAtMs" AS "ms" FROM ${allSale}`)
  const keys = [...new Set(quarters.map(row => partitionKeyOf(new Date(Number(row.ms)), 'QUARTER')))].sort()

  for (const key of keys) {
    const range = partitionRange(key)
    const target = await router.forWrite(sql, SALE_HISTORY_GROUP, range.start as Date, now)

    if (target.partitionKey !== key) throw new SaleHistoryQuarterError(`La venta del trimestre ${key} se enrutaría a ${target.partitionKey}`)
    const saleNos = `SELECT "saleNo" FROM ${source.sale} WHERE "createdAtMs" >= ${range.start?.getTime()} AND "createdAtMs" < ${range.end?.getTime()}`

    for (const { logical, scope } of TABLES) {
      const from = source[logical]; const to = String(target[logical])
      const columns = await columnsOf(sql, from)

      if (columns.join(',') !== (await columnsOf(sql, to)).join(',')) throw new SaleHistoryQuarterError(`Columnas distintas entre ${from} y ${to}: plantillas de versión distinta`)
      const list = columns.map(c => `"${c}"`).join(',')

      await sql.exec(`INSERT INTO ${to} (${list}) SELECT ${list} FROM ${from} WHERE ${scope(allPattern, saleNos)}`)
    }
    const [{ n }] = await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${source.sale} WHERE "saleNo" IN (${saleNos})`)

    moved[key] = Number(n)
    await sql.exec(`UPDATE ${sql.table('sale_index')} SET "partitionKey" = :key WHERE "partitionKey" = :all AND "saleNo" IN (${saleNos})`, { key, all: ALL })
    // Children first: their foreign keys point at the rows being removed.
    for (const { logical, scope } of [...TABLES].reverse()) await sql.exec(`DELETE FROM ${source[logical]} WHERE ${scope(allPattern, saleNos)}`)
  }

  const after = await facts(sql, router)

  for (const { logical } of TABLES) {
    if (after[logical] !== before[logical]) throw new SaleHistoryQuarterError(`${logical}: antes ${before[logical]}, después ${after[logical]}`)
  }
  const [left] = await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${allSale}`)

  if (Number(left.n) !== 0) throw new SaleHistoryQuarterError(`Quedaron ${left.n} ventas en la partición única`)
  const [stale] = await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('sale_index')} WHERE "partitionKey" = :all`, { all: ALL })

  if (Number(stale.n) !== 0) throw new SaleHistoryQuarterError(`sale_index aún apunta ${stale.n} ventas a la partición única`)

  return { activated: true, activeFrom: activeFrom.toISOString(), moved }
}
