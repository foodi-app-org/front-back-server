import type { Sequelize } from 'sequelize'
import { sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'

import {
perPartitionSql, SALE_SLOT_MS, salePartitionKeys, type SalePartitionTables
} from '../../../status_order/infrastructure/persistence/sale-history.views'
import { allocateMinor } from '../../domain/allocate-minor'
import { ORIGINAL_MINOR_SQL } from './sale-amounts.sql'

/**
 * Sale rollup: totals per 15-minute UTC slot and sale status, kept next to the sale history so a
 * period read (dashboard trend, indicators, sales by category) adds a few thousand stored rows
 * instead of re-reading every sale and line of the period.
 *
 * Freshness: triggers on sale_index mark the slot of every sale created, moved or whose status
 * changes as dirty, in the same transaction as the change (no write path can skip it).
 * `refreshSaleRollup` recomputes only the dirty slots. Reads are exact even before a refresh: a
 * dirty slot is computed live, never taken from the stored totals; so are the partial slots at
 * the edges of a range that does not start or end on a slot boundary.
 *
 * Money is stored in integer minor units. By category, each sale's merchandise net is split among
 * its categories with allocateMinor (largest remainder): the categories of a sale add up exactly to
 * its net. Refunds are not rolled up: callers read them live by confirmation date.
 *
 * SQLite only (the triggers). Without the tables (Postgres, test databases without migrations)
 * every read falls back to the live computation, with identical results.
 */
export const SALE_ROLLUP = {
  slot: 'sale_rollup_slot',
  category: 'sale_rollup_category',
  product: 'sale_rollup_product',
  dirty: 'sale_rollup_dirty',
  total: 'sale_rollup_total'
} as const

type ReadPort = { query: SqlPort['query'], table: (name: string) => string }

/**
 * Money measures of a sale, in integer minor units, as expressions over the header `o`:
 * originalMinor is the recognized merchandise (indicators, trend); discountMinor the discount
 * clamped at 0; gross/discountRaw/headerNet are the header columns as stored (total-sales KPI).
 */
const MEASURES = {
  originalMinor: ORIGINAL_MINOR_SQL,
  discountMinor: `CASE WHEN ${minorSql('discountAmount')} < 0 THEN 0 ELSE ${minorSql('discountAmount')} END`,
  taxMinor: 'CAST(ROUND(100 * (COALESCE(o."taxIncludedTotal", 0) + COALESCE(o."taxAddedTotal", 0))) AS INTEGER)',
  tipMinor: minorSql('tip'),
  deliveryMinor: minorSql('valueDelivery'),
  grossMinor: minorSql('totalProductsPrice'),
  discountRawMinor: minorSql('discountAmount'),
  headerNetMinor: 'CAST(ROUND(100 * COALESCE(o."netTotal", o."totalProductsPrice", 0)) AS INTEGER)'
} as const

type Measure = keyof typeof MEASURES
const MEASURE_NAMES = Object.keys(MEASURES) as Measure[]

export type SaleTotals = { idStatus: string, sales: number, units: number } & Record<Measure, bigint>
export type SlotTotals = SaleTotals & { slot: number }

export interface CategoryTotals {
  slot: number
  idStatus: string
  /** Category id of the sold line ('' when the line has none). */
  categoryId: string
  netMinor: bigint
  units: number
}

/**
 * Per product (catalog id of the sold line): units, gross and the line's share of the sale's
 * merchandise net, in integer minor units. Same rule as "Top productos": each line or extra row
 * keeps round(round(100 × value) × ratio), ratio = merchandise net / order gross clamped to [0, 1].
 */
export interface ProductSlotTotals {
  slot: number
  idStatus: string
  productId: string
  units: number
  grossMinor: bigint
  netMinor: bigint
}

/** Range of slots [from, to) of interest; times are epoch ms. */
interface Window { fromMs: number, toMs: number }

const big = (value: unknown): bigint => BigInt(String(value ?? 0).split('.')[0])
const minorOf = (column: string): string => minorSql(column)

/**
 * Join order (CROSS JOIN = INNER JOIN whose left side SQLite keeps as the outer loop): the window's sales
 * from the index, then each sale by primary key, its lines by `saleNo`, their extras by `lineNo`. Fixed on
 * purpose: with planner statistics taken while the partition was tiny, SQLite nested full scans and the
 * category rollup of 2 000 sales took 618 s (0.39 s with this order), blocking every sale on the shared
 * connection (stage-6 load test). It limits the damage, it does not remove it (a "1 row" estimate still
 * makes SQLite scan instead of seek): fresh statistics are the fix (`analyzeStaleTables` restricted to `rollupSourceTable`,
 * sale-maintenance-worker, run before each sync). Results are identical; only the join order is pinned.
 */
function minorSql (column: string): string { return `CAST(ROUND(100 * COALESCE(o."${column}", 0)) AS INTEGER)` }
const slotOf = (column: string): string => `CAST(${column} / ${SALE_SLOT_MS} AS INTEGER)`
const triggerPrefix = (table: string): string => `srl_${table.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

/**
 * Condition over sale_index `i` for a list of [from, to) ms windows (integers, inlined). Few windows
 * become ranges; many (a rebuild touches thousands of scattered slots) become one bounding range
 * plus an IN list of whole slots, since a long OR chain exceeds SQLite's expression depth.
 */
function windowsSql (windows: readonly Window[]): string {
  const range = (w: Window): string => `(i."createdAtMs" >= ${Math.trunc(w.fromMs)} AND i."createdAtMs" < ${Math.trunc(w.toMs)})`

  if (windows.length <= 16) return windows.map(range).join(' OR ')
  const aligned = windows.filter(w => w.fromMs % SALE_SLOT_MS === 0 && w.toMs % SALE_SLOT_MS === 0)
  const partial = windows.filter(w => !aligned.includes(w))
  const slots: number[] = []

  for (const w of aligned) for (let s = w.fromMs / SALE_SLOT_MS; s < w.toMs / SALE_SLOT_MS; s++) slots.push(s)
  const bounds = { fromMs: Math.min(...aligned.map(w => w.fromMs)), toMs: Math.max(...aligned.map(w => w.toMs)) }
  const whole = `(${range(bounds)} AND ${slotOf('i."createdAtMs"')} IN (${slots.join(',')}))`

  return [...partial.map(range), whole].join(' OR ')
}

/** Consecutive slots merged into ms windows. */
function slotWindows (slots: readonly number[]): Window[] {
  const sorted = [...slots].sort((a, b) => a - b)
  const out: Window[] = []

  for (const slot of sorted) {
    const last = out[out.length - 1]

    if (last && last.toMs === slot * SALE_SLOT_MS) last.toMs += SALE_SLOT_MS
    else out.push({ fromMs: slot * SALE_SLOT_MS, toMs: (slot + 1) * SALE_SLOT_MS })
  }

  return out
}

async function partitionsOf (port: ReadPort, windows: readonly Window[]): Promise<string[]> {
  if (!windows.length) return []

  return await salePartitionKeys(port, {
    fromMs: Math.min(...windows.map(w => w.fromMs)),
    toMs: Math.max(...windows.map(w => w.toMs))
  })
}

const statusSql = (statusIds?: readonly string[]): string => statusIds ? 'AND i."idStatus" IN (:statusIds)' : ''

/** Live slot totals of the sales created in `windows` (optionally only some statuses). */
async function liveSlots (port: ReadPort, windows: readonly Window[], statusIds?: readonly string[]): Promise<SlotTotals[]> {
  if (!windows.length || (statusIds && !statusIds.length)) return []
  const keys = await partitionsOf(port, windows)

  if (!keys.length) return []
  const sql = await perPartitionSql(port, keys, (p: SalePartitionTables) => `
      SELECT ${slotOf('i."createdAtMs"')} AS "slot", i."idStatus" AS "idStatus", COUNT(*) AS "sales",
        ${MEASURE_NAMES.map(name => `SUM(${MEASURES[name]}) AS "${name}"`).join(',\n        ')},
        SUM((SELECT COALESCE(SUM(l."quantity"), 0) FROM ${p.line} l WHERE l."saleNo" = o."saleNo")) AS "units"
      FROM ${p.index} i
      CROSS JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
      WHERE ${statusIds ? '' : '+'}i."partitionKey" = '${p.key}' ${statusSql(statusIds)} AND (${windowsSql(windows)})
      GROUP BY 1, 2`,
  `SELECT 0 AS "slot", '' AS "idStatus", 0 AS "sales", ${MEASURE_NAMES.map(name => `0 AS "${name}"`).join(', ')}, 0 AS "units" WHERE 1 = 0`)
  // Without a status filter the only index for `partitionKey = …` is ("partitionKey", "saleNo"): SQLite
  // took it and walked the whole quarter for a few edge or dirty slots (1 M sales: 540 ms per count of the
  // recent-orders widget). Unary `+` keeps the condition but not that index, so each window is a
  // ("createdAtMs") range (<10 ms). With statusIds the status indexes already lead with the range.
  const rows = await port.query<Record<string, unknown>>(sql, statusIds ? { statusIds: [...statusIds] } : {})

  return mergeSlots(rows.map(toSlot))
}

function toTotals (row: Record<string, unknown>): SaleTotals {
  const out = { idStatus: String(row.idStatus), sales: Number(row.sales ?? 0), units: Number(row.units ?? 0) } as SaleTotals

  for (const name of MEASURE_NAMES) out[name] = big(row[name])

  return out
}

function toSlot (row: Record<string, unknown>): SlotTotals {
  return { ...toTotals(row), slot: Number(row.slot) }
}

function addTotals<T extends SaleTotals> (acc: T, row: SaleTotals): void {
  acc.sales += row.sales
  acc.units += row.units
  for (const name of MEASURE_NAMES) acc[name] += row[name]
}

function mergeSlots (rows: readonly SlotTotals[]): SlotTotals[] {
  const out = new Map<string, SlotTotals>()

  for (const row of rows) {
    const key = `${row.slot}|${row.idStatus}`
    const acc = out.get(key)

    if (!acc) { out.set(key, { ...row }); continue }
    addTotals(acc, row)
  }

  return [...out.values()]
}

/**
 * Live category totals. Per sale: gross per category (lines and their extras, in cents), then the
 * merchandise net split by allocateMinor. Net = netTotal minus the added tax (not merchandise),
 * clamped to [0, gross]; legacy sales without netTotal use gross minus discount. A sale with no
 * positive gross keeps each category's gross (same rule as before the rollup).
 */
async function liveCategories (port: ReadPort, windows: readonly Window[], statusIds?: readonly string[]): Promise<CategoryTotals[]> {
  if (!windows.length || (statusIds && !statusIds.length)) return []
  const keys = await partitionsOf(port, windows)

  if (!keys.length) return []
  const sql = await perPartitionSql(port, keys, (p: SalePartitionTables) => `
      SELECT * FROM (
        WITH s AS (
          SELECT i."saleNo" AS "saleNo", ${slotOf('i."createdAtMs"')} AS "slot", i."idStatus" AS "idStatus",
            CASE WHEN o."netTotal" IS NULL THEN NULL
              ELSE CAST(ROUND(100 * (o."netTotal" - COALESCE(o."taxAddedTotal", 0))) AS INTEGER) END AS "netCents",
            ${minorOf('discountAmount')} AS "discountCents"
          FROM ${p.index} i
          CROSS JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
          WHERE i."partitionKey" = '${p.key}' ${statusSql(statusIds)} AND (${windowsSql(windows)})
        ),
        c AS (
          SELECT l."saleNo" AS "saleNo", l."categoryId" AS "categoryId",
            CAST(ROUND(100 * COALESCE(l."unitPrice", 0) * COALESCE(l."quantity", 1)) AS INTEGER) AS "gross",
            COALESCE(l."quantity", 1) AS "units"
          FROM s CROSS JOIN ${p.line} l ON l."saleNo" = s."saleNo"
          UNION ALL
          SELECT l."saleNo", l."categoryId",
            CAST(ROUND(100 * COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1)) AS INTEGER), 0
          FROM s CROSS JOIN ${p.line} l ON l."saleNo" = s."saleNo"
          CROSS JOIN ${p.extra} e ON e."lineNo" = l."lineNo"
        )
        SELECT '${p.key}' AS "partitionKey", s."saleNo", s."slot", s."idStatus", s."netCents", s."discountCents",
          COALESCE(c."categoryId", '') AS "categoryId", SUM(c."gross") AS "gross", SUM(c."units") AS "units"
        FROM c INNER JOIN s ON s."saleNo" = c."saleNo"
        GROUP BY s."saleNo", COALESCE(c."categoryId", '')
      )`,
  'SELECT \'\' AS "partitionKey", 0 AS "saleNo", 0 AS "slot", \'\' AS "idStatus", NULL AS "netCents", 0 AS "discountCents", \'\' AS "categoryId", 0 AS "gross", 0 AS "units" WHERE 1 = 0')
  const rows = await port.query<Record<string, unknown>>(sql, statusIds ? { statusIds: [...statusIds] } : {})
  const bySale = new Map<string, Array<Record<string, unknown>>>()

  for (const row of rows) {
    const key = `${String(row.partitionKey)}|${String(row.saleNo)}`
    const list = bySale.get(key) ?? []

    list.push(row)
    bySale.set(key, list)
  }
  const out = new Map<string, CategoryTotals>()

  for (const parts of bySale.values()) {
    const weights = parts.map(part => big(part.gross))
    const gross = weights.reduce((a, b) => a + b, 0n)
    let shares: bigint[]

    if (gross <= 0n) shares = weights
    else {
      const head = parts[0]
      const raw = head.netCents === null || head.netCents === undefined
        ? gross - (big(head.discountCents) > 0n ? big(head.discountCents) : 0n)
        : big(head.netCents)
      const target = raw < 0n ? 0n : (raw > gross ? gross : raw)

      shares = target === gross ? weights : allocateMinor(target, weights)
    }
    parts.forEach((part, index) => {
      const key = `${Number(part.slot)}|${String(part.idStatus)}|${String(part.categoryId)}`
      const acc = out.get(key)

      if (acc) { acc.netMinor += shares[index]; acc.units += Number(part.units ?? 0)

 return }
      out.set(key, {
        slot: Number(part.slot), idStatus: String(part.idStatus), categoryId: String(part.categoryId),
        netMinor: shares[index], units: Number(part.units ?? 0)
      })
    })
  }

  return [...out.values()]
}

/**
 * Product totals of the sales in `windows`, per slot, status and product. The order gross is
 * computed ONCE per sale (a sale with thousands of lines is read in O(lines), not O(lines²)) with
 * the same expressions as before, so the floating ratio and every rounding are identical. With
 * `productId`, only that product's lines (driven by the line's product index).
 */
async function liveProducts (port: ReadPort, windows: readonly Window[], statusIds?: readonly string[], productId?: string): Promise<ProductSlotTotals[]> {
  if (!windows.length || (statusIds && !statusIds.length)) return []
  const keys = await partitionsOf(port, windows)

  if (!keys.length) return []
  const only = productId ? 'AND l."productId" = :productId' : 'AND l."productId" IS NOT NULL'
  const sql = await perPartitionSql(port, keys, (p: SalePartitionTables) => `
      SELECT x."slot", x."idStatus", x."productId", x."units", x."grossMinor", x."netMinor" FROM (
        -- MATERIALIZED: the order gross is computed once per sale, never once per product row.
        WITH s AS MATERIALIZED (
          SELECT i."saleNo" AS "saleNo", ${slotOf('i."createdAtMs"')} AS "slot", i."idStatus" AS "idStatus",
            o."netTotal" - COALESCE(o."taxAddedTotal", 0) AS "merchNet",
            COALESCE(o."discountAmount", 0) AS "orderDiscount",
            (SELECT COALESCE(SUM(CASE WHEN COALESCE(c."free", false) THEN 0 ELSE COALESCE(c."unitPrice", 0) * COALESCE(c."quantity", 1) END), 0)
               FROM ${p.line} c WHERE c."saleNo" = o."saleNo")
            + (SELECT COALESCE(SUM(CASE WHEN COALESCE(f."free", false) THEN 0 ELSE COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1) END), 0)
               FROM ${p.line} f CROSS JOIN ${p.extra} e ON e."lineNo" = f."lineNo" WHERE f."saleNo" = o."saleNo") AS "orderGross"
          FROM ${p.index} i
          CROSS JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
          WHERE i."partitionKey" = '${p.key}' ${statusSql(statusIds)} AND (${windowsSql(windows)})
            ${productId ? `AND i."saleNo" IN (SELECT x."saleNo" FROM ${p.line} x WHERE x."productId" = :productId)` : ''}
        ),
        r AS (
          SELECT s."saleNo", l."productId" AS "productId", COALESCE(l."quantity", 1) AS "units",
            CASE WHEN COALESCE(l."free", false) THEN 0 ELSE COALESCE(l."unitPrice", 0) * COALESCE(l."quantity", 1) END AS "revenue"
          FROM s CROSS JOIN ${p.line} l ON l."saleNo" = s."saleNo" ${only}
          UNION ALL
          SELECT s."saleNo", l."productId", 0,
            CASE WHEN COALESCE(l."free", false) THEN 0 ELSE COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1) END
          FROM s CROSS JOIN ${p.line} l ON l."saleNo" = s."saleNo" ${only}
          CROSS JOIN ${p.extra} e ON e."lineNo" = l."lineNo"
        )
        SELECT s."slot" AS "slot", s."idStatus" AS "idStatus", r."productId" AS "productId", SUM(r."units") AS "units",
          SUM(CAST(ROUND(100 * r."revenue") AS INTEGER)) AS "grossMinor",
          SUM(CAST(ROUND(CAST(ROUND(100 * r."revenue") AS INTEGER) *
            CASE WHEN COALESCE(s."orderGross", 0) > 0
              THEN MIN(1.0, MAX(0.0, COALESCE(s."merchNet", s."orderGross" - s."orderDiscount") * 1.0 / s."orderGross"))
              ELSE 1.0 END) AS INTEGER)) AS "netMinor"
        FROM r INNER JOIN s ON s."saleNo" = r."saleNo"
        GROUP BY s."slot", s."idStatus", r."productId"
      ) x`,
  'SELECT 0 AS "slot", \'\' AS "idStatus", \'\' AS "productId", 0 AS "units", 0 AS "grossMinor", 0 AS "netMinor" WHERE 1 = 0')
  const params: Record<string, unknown> = {}

  if (statusIds) params.statusIds = [...statusIds]
  if (productId) params.productId = productId
  const out = new Map<string, ProductSlotTotals>()

  for (const row of await port.query<Record<string, unknown>>(sql, params)) {
    const key = `${Number(row.slot)}|${String(row.idStatus)}|${String(row.productId)}`
    const acc = out.get(key)

    if (acc) { acc.units += Number(row.units ?? 0); acc.grossMinor += big(row.grossMinor); acc.netMinor += big(row.netMinor); continue }
    out.set(key, { slot: Number(row.slot), idStatus: String(row.idStatus), productId: String(row.productId), units: Number(row.units ?? 0), grossMinor: big(row.grossMinor), netMinor: big(row.netMinor) })
  }

  return [...out.values()]
}

const installed = new Map<string, boolean>()

/** Whether the rollup tables exist for the port's tenant (cached once found). */
export async function hasRollup (port: ReadPort, table: string = SALE_ROLLUP.dirty): Promise<boolean> {
  const name = port.table(table)

  if (installed.get(name)) return true
  try {
    const rows = await port.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name',
      { name: name.replace(/^"|"$/g, '') })
    const found = Number(rows[0]?.n ?? 0) > 0

    if (found) installed.set(name, true)

    return found
  } catch {
    return false
  }
}

/**
 * Plan of a read over [fromMs, toMs): stored totals for the clean whole slots, live windows for
 * the dirty slots and the partial edges.
 */
async function plan (port: ReadPort, range: Window, table: string = SALE_ROLLUP.dirty): Promise<{ stored: { from: number, to: number, dirty: number[] } | null, live: Window[] }> {
  if (range.toMs <= range.fromMs) return { stored: null, live: [] }
  if (!await hasRollup(port) || !await hasRollup(port, table)) return { stored: null, live: [range] }
  const from = Math.ceil(range.fromMs / SALE_SLOT_MS)
  const to = Math.floor(range.toMs / SALE_SLOT_MS)

  if (from >= to) return { stored: null, live: [range] }
  const dirty = (await port.query<{ slot: number | string }>(
    `SELECT "slot" FROM ${port.table(SALE_ROLLUP.dirty)} WHERE "slot" >= :from AND "slot" < :to`, { from, to })).map(row => Number(row.slot))
  const live: Window[] = []

  if (range.fromMs < from * SALE_SLOT_MS) live.push({ fromMs: range.fromMs, toMs: from * SALE_SLOT_MS })
  if (to * SALE_SLOT_MS < range.toMs) live.push({ fromMs: to * SALE_SLOT_MS, toMs: range.toMs })
  live.push(...slotWindows(dirty))

  return { stored: { from, to, dirty }, live }
}

const exclude = (dirty: readonly number[]): string => dirty.length ? `AND "slot" NOT IN (${dirty.map(Math.trunc).join(',')})` : ''

/** Slot totals of the sales created in [fromMs, toMs) with one of `statusIds`. Exact. */
export async function rollupSlots (port: ReadPort, range: Window & { statusIds: readonly string[] }): Promise<SlotTotals[]> {
  if (!range.statusIds.length) return []
  const { stored, live } = await plan(port, range)
  const out = await liveSlots(port, live, range.statusIds)

  if (!stored) return out
  const rows = await port.query<Record<string, unknown>>(
    `SELECT * FROM ${port.table(SALE_ROLLUP.slot)}
      WHERE "slot" >= :from AND "slot" < :to AND "idStatus" IN (:statusIds) ${exclude(stored.dirty)}`,
    { from: stored.from, to: stored.to, statusIds: [...range.statusIds] })

  return mergeSlots([...out, ...rows.map(toSlot)])
}

/** Category totals (merchandise net, units) of the sales created in [fromMs, toMs). Exact. */
export async function rollupCategories (port: ReadPort, range: Window & { statusIds: readonly string[] }): Promise<Array<{ categoryId: string, netMinor: bigint, units: number }>> {
  if (!range.statusIds.length) return []
  const { stored, live } = await plan(port, range)
  const totals = new Map<string, { categoryId: string, netMinor: bigint, units: number }>()
  const add = (categoryId: string, netMinor: bigint, units: number): void => {
    const acc = totals.get(categoryId)

    if (acc) { acc.netMinor += netMinor; acc.units += units } else totals.set(categoryId, { categoryId, netMinor, units })
  }

  for (const row of await liveCategories(port, live, range.statusIds)) add(row.categoryId, row.netMinor, row.units)
  if (stored) {
    const rows = await port.query<{ categoryId: string, netMinor: number | string, units: number | string }>(
      `SELECT "categoryId", SUM("netMinor") AS "netMinor", SUM("units") AS "units" FROM ${port.table(SALE_ROLLUP.category)}
        WHERE "slot" >= :from AND "slot" < :to AND "idStatus" IN (:statusIds) ${exclude(stored.dirty)}
        GROUP BY "categoryId"`,
      { from: stored.from, to: stored.to, statusIds: [...range.statusIds] })

    for (const row of rows) add(String(row.categoryId), big(row.netMinor), Number(row.units ?? 0))
  }

  return [...totals.values()]
}

/** Product totals (line share of the merchandise net, units) of the sales created in [fromMs, toMs), all products or only `productId`. Exact. */
export async function rollupProducts (port: ReadPort, range: Window & { statusIds: readonly string[], productId?: string }): Promise<Array<{ productId: string, netMinor: bigint, units: number }>> {
  if (!range.statusIds.length) return []
  const { stored, live } = await plan(port, range, SALE_ROLLUP.product)
  const totals = new Map<string, { productId: string, netMinor: bigint, units: number }>()
  const add = (productId: string, netMinor: bigint, units: number): void => {
    const acc = totals.get(productId)

    if (acc) { acc.netMinor += netMinor; acc.units += units } else totals.set(productId, { productId, netMinor, units })
  }

  for (const row of await liveProducts(port, live, range.statusIds, range.productId)) add(row.productId, row.netMinor, row.units)
  if (stored) {
    const only = range.productId ? 'AND "productId" = :productId' : ''
    const rows = await port.query<{ productId: string, netMinor: number | string, units: number | string }>(
      `SELECT "productId", SUM("netMinor") AS "netMinor", SUM("units") AS "units" FROM ${port.table(SALE_ROLLUP.product)}
        WHERE "slot" >= :from AND "slot" < :to AND "idStatus" IN (:statusIds) ${only} ${exclude(stored.dirty)}
        GROUP BY "productId"`,
      { from: stored.from, to: stored.to, statusIds: [...range.statusIds], ...(range.productId ? { productId: range.productId } : {}) })

    for (const row of rows) add(String(row.productId), big(row.netMinor), Number(row.units ?? 0))
  }

  return [...totals.values()]
}

/**
 * One product's totals per slot of the sales created in [fromMs, toMs) with one of `statusIds`:
 * stored slots read by the product's primary-key range, dirty and edge slots computed live. Exact.
 * `bucket` maps a slot to the caller's bucket (e.g. month in the business zone) in SQL, so at most
 * one row per bucket travels.
 */
export async function rollupProductBuckets (
  port: ReadPort,
  range: Window & { statusIds: readonly string[], productId: string, bucket: (slot: string) => string, bucketOfSlot: (slot: number) => number | null }
): Promise<Map<number, { units: number, grossMinor: bigint, netMinor: bigint }>> {
  const out = new Map<number, { units: number, grossMinor: bigint, netMinor: bigint }>()
  const add = (bucket: number | null, units: number, gross: bigint, net: bigint): void => {
    if (bucket === null) return
    const acc = out.get(bucket)

    if (acc) { acc.units += units; acc.grossMinor += gross; acc.netMinor += net } else out.set(bucket, { units, grossMinor: gross, netMinor: net })
  }

  if (!range.statusIds.length) return out
  const { stored, live } = await plan(port, range, SALE_ROLLUP.product)

  for (const row of await liveProducts(port, live, range.statusIds, range.productId)) add(range.bucketOfSlot(row.slot), row.units, row.grossMinor, row.netMinor)
  if (stored) {
    const rows = await port.query<Record<string, unknown>>(
      `SELECT ${range.bucket('"slot"')} AS "bucket", SUM("units") AS "units", SUM("grossMinor") AS "grossMinor", SUM("netMinor") AS "netMinor"
        FROM ${port.table(SALE_ROLLUP.product)}
        WHERE "productId" = :productId AND "slot" >= :from AND "slot" < :to AND "idStatus" IN (:statusIds) ${exclude(stored.dirty)}
        GROUP BY 1`,
      { productId: range.productId, from: stored.from, to: stored.to, statusIds: [...range.statusIds] })

    for (const row of rows) add(row.bucket === null ? null : Number(row.bucket), Number(row.units ?? 0), big(row.grossMinor), big(row.netMinor))
  }

  return out
}

/**
 * All-time sold units per product (sales with one of `statusIds`): stored slots read by each
 * product's primary-key range, dirty slots computed live. Independent of the history size.
 */
export async function rollupProductUnits (port: ReadPort, input: { productIds: readonly string[], statusIds: readonly string[] }): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const ids = [...new Set(input.productIds)]

  if (!ids.length || !input.statusIds.length) return out
  const add = (productId: string, units: number): void => { out.set(productId, (out.get(productId) ?? 0) + units) }
  const { stored, live } = await plan(port, { fromMs: 0, toMs: END_OF_TIME_MS }, SALE_ROLLUP.product)
  const wanted = new Set(ids)

  if (!stored) {
    // No rollup (Postgres, tenant not migrated): each product's lines, live.
    for (const productId of ids) {
      for (const row of await liveProducts(port, live, input.statusIds, productId)) add(row.productId, row.units)
    }

    return out
  }
  for (const row of await liveProducts(port, live, input.statusIds)) if (wanted.has(row.productId)) add(row.productId, row.units)
  const rows = await port.query<{ productId: string, units: number | string }>(
    `SELECT "productId", SUM("units") AS "units" FROM ${port.table(SALE_ROLLUP.product)}
      WHERE "productId" IN (:ids) AND "idStatus" IN (:statusIds) ${exclude(stored.dirty)}
      GROUP BY "productId"`,
    { ids, statusIds: [...input.statusIds] })

  for (const row of rows) add(String(row.productId), Number(row.units ?? 0))

  return out
}

/** Latest instant the registry compares as text (four-digit year): the open end of all-time reads. */
const END_OF_TIME_MS = Date.UTC(9999, 11, 31)

/**
 * Sales per status (every status) created in [fromMs, toMs): clean slots summed in SQL, dirty slots
 * and partial edge slots computed live. A few rows whatever the number of sales. Null without the
 * rollup (Postgres, not migrated): the caller counts the sales itself.
 */
export async function rollupStatusCounts (port: ReadPort, range: Window): Promise<Map<string, number> | null> {
  if (!await hasRollup(port)) return null
  const out = new Map<string, number>()

  if (range.toMs <= range.fromMs) return out
  const add = (idStatus: string, sales: number): void => { out.set(idStatus, (out.get(idStatus) ?? 0) + sales) }
  const { stored, live } = await plan(port, range)

  if (stored) {
    const rows = await port.query<{ idStatus: string, sales: number | string }>(
      `SELECT "idStatus", SUM("sales") AS "sales" FROM ${port.table(SALE_ROLLUP.slot)}
        WHERE "slot" >= :from AND "slot" < :to ${exclude(stored.dirty)} GROUP BY "idStatus"`, { from: stored.from, to: stored.to })

    for (const row of rows) add(String(row.idStatus), Number(row.sales ?? 0))
  }
  for (const row of await liveSlots(port, live)) add(row.idStatus, row.sales)

  return out
}

/**
 * Sales of one status per 15-minute slot in [fromMs, toMs): clean slots from the rollup, dirty and
 * partial edge slots counted live on sale_index (no header join). A few thousand rows at most, used
 * to seek deep pages without stepping over every earlier sale. Null without the rollup.
 */
export async function rollupStatusSlots (port: ReadPort, range: Window, idStatus: string): Promise<Map<number, number> | null> {
  if (!await hasRollup(port)) return null
  const out = new Map<number, number>()

  if (range.toMs <= range.fromMs) return out
  const add = (slot: number, sales: number): void => { if (sales) out.set(slot, (out.get(slot) ?? 0) + sales) }
  const { stored, live } = await plan(port, range)

  if (stored) {
    const rows = await port.query<{ slot: number | string, sales: number | string }>(
      `SELECT "slot", "sales" FROM ${port.table(SALE_ROLLUP.slot)}
        WHERE "idStatus" = :idStatus AND "slot" >= :from AND "slot" < :to ${exclude(stored.dirty)}`, { idStatus, from: stored.from, to: stored.to })

    for (const row of rows) add(Number(row.slot), Number(row.sales ?? 0))
  }
  if (live.length) {
    const rows = await port.query<{ slot: number | string, sales: number | string }>(
      `SELECT ${slotOf('i."createdAtMs"')} AS "slot", COUNT(*) AS "sales" FROM ${port.table('sale_index')} i
        WHERE i."idStatus" = :idStatus AND (${windowsSql(live)}) GROUP BY 1`, { idStatus })

    for (const row of rows) add(Number(row.slot), Number(row.sales ?? 0))
  }

  return out
}

/**
 * All-time totals per status of the sales with one of `statusIds`: the running totals, corrected
 * for the dirty slots (their stored part is taken out and their live part added, in one snapshot).
 * Reads a handful of rows whatever the size of the history. Without the totals table (Postgres,
 * not migrated) it is computed live over the whole history.
 */
export async function rollupGrandTotals (port: ReadPort, statusIds: readonly string[]): Promise<SaleTotals[]> {
  if (!statusIds.length) return []
  const byStatus = new Map<string, SaleTotals>()
  const add = (row: SaleTotals): void => {
    const acc = byStatus.get(row.idStatus)

    if (acc) addTotals(acc, row); else byStatus.set(row.idStatus, { ...row })
  }

  if (!await hasRollup(port, SALE_ROLLUP.total)) {
    for (const row of await liveSlots(port, [{ fromMs: 0, toMs: END_OF_TIME_MS }], statusIds)) add(row)

    return [...byStatus.values()]
  }
  const dirty = (await port.query<{ slot: number | string }>(`SELECT "slot" FROM ${port.table(SALE_ROLLUP.dirty)}`)).map(row => Number(row.slot))
  const columns = ['sales', ...MEASURE_NAMES, 'units']
  const rows = await port.query<Record<string, unknown>>(
    `SELECT "idStatus", ${columns.map(c => `"${c}"`).join(', ')} FROM ${port.table(SALE_ROLLUP.total)} WHERE "idStatus" IN (:statusIds)
     ${dirty.length ? `UNION ALL SELECT "idStatus", ${columns.map(c => `-"${c}"`).join(', ')} FROM ${port.table(SALE_ROLLUP.slot)}
       WHERE "idStatus" IN (:statusIds) AND "slot" IN (${dirty.map(Math.trunc).join(',')})` : ''}`,
    { statusIds: [...statusIds] })

  for (const row of rows) add(toTotals(row))
  for (const row of await liveSlots(port, slotWindows(dirty), statusIds)) add(row)

  return [...byStatus.values()]
}

/** Creates the rollup tables and the sale_index triggers, or upgrades an older install (idempotent). */
export async function installSaleRollup (sql: SqlPort): Promise<void> {
  const measureColumns = MEASURE_NAMES.map(name => `"${name}" INTEGER NOT NULL DEFAULT 0`).join(', ')
  const index = sql.table('sale_index')
  const dirty = sql.table(SALE_ROLLUP.dirty)
  const prefix = triggerPrefix(index)
  // Each mark bumps the slot's revision: a refresh computed outside the write lock applies a slot
  // only if its revision did not move meanwhile (sale-rollup sync).
  const mark = (row: 'NEW' | 'OLD'): string =>
    `INSERT INTO ${dirty} ("slot", "rev") VALUES (${slotOf(`${row}."createdAtMs"`)}, 1) ON CONFLICT ("slot") DO UPDATE SET "rev" = "rev" + 1;`
  const statements = [
    `CREATE TABLE IF NOT EXISTS ${sql.table(SALE_ROLLUP.slot)} (
      "slot" INTEGER NOT NULL, "idStatus" TEXT NOT NULL, "sales" INTEGER NOT NULL, ${measureColumns}, "units" INTEGER NOT NULL,
      PRIMARY KEY ("slot", "idStatus")) WITHOUT ROWID`,
    `CREATE TABLE IF NOT EXISTS ${sql.table(SALE_ROLLUP.category)} (
      "slot" INTEGER NOT NULL, "idStatus" TEXT NOT NULL, "categoryId" TEXT NOT NULL,
      "netMinor" INTEGER NOT NULL, "units" INTEGER NOT NULL,
      PRIMARY KEY ("slot", "idStatus", "categoryId")) WITHOUT ROWID`,
    `CREATE TABLE IF NOT EXISTS ${dirty} ("slot" INTEGER NOT NULL PRIMARY KEY, "rev" INTEGER NOT NULL DEFAULT 1)`,
    // Product first: one product's period is one primary-key range.
    `CREATE TABLE IF NOT EXISTS ${sql.table(SALE_ROLLUP.product)} (
      "productId" TEXT NOT NULL, "slot" INTEGER NOT NULL, "idStatus" TEXT NOT NULL,
      "units" INTEGER NOT NULL, "grossMinor" INTEGER NOT NULL, "netMinor" INTEGER NOT NULL,
      PRIMARY KEY ("productId", "slot", "idStatus")) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS "${prefix}_product_slot" ON ${sql.table(SALE_ROLLUP.product)} ("slot")`,
    `CREATE TRIGGER IF NOT EXISTS "${prefix}_ins" AFTER INSERT ON ${index} BEGIN ${mark('NEW')} END`,
    `CREATE TRIGGER IF NOT EXISTS "${prefix}_upd" AFTER UPDATE OF "idStatus", "createdAtMs", "partitionKey", "saleNo", "netTotal" ON ${index}
      BEGIN ${mark('OLD')} ${mark('NEW')} END`,
    `CREATE TRIGGER IF NOT EXISTS "${prefix}_del" AFTER DELETE ON ${index} BEGIN ${mark('OLD')} END`
  ]
  // v1 (first install) had no revision column and marked with INSERT OR IGNORE: add the column and
  // replace the triggers. Idempotent: the triggers are always recreated with the current body.
  const hadProducts = (await sql.query('SELECT 1 AS "x" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name',
    { name: sql.table(SALE_ROLLUP.product).replace(/^"|"$/g, '') })).length > 0

  for (const statement of statements.slice(0, 5)) await sql.exec(statement)
  const columns = await sql.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:table)', { table: dirty.replace(/^"|"$/g, '') })

  if (!columns.some(column => column.name === 'rev')) await sql.exec(`ALTER TABLE ${dirty} ADD COLUMN "rev" INTEGER NOT NULL DEFAULT 1`)
  for (const suffix of ['ins', 'upd', 'del']) await sql.exec(`DROP TRIGGER IF EXISTS "${prefix}_${suffix}"`)
  for (const statement of statements.slice(5)) await sql.exec(statement)
  // Measures added after v1 (stored as 0 until the slots are rebuilt: the migration rebuilds all).
  const slotTable = sql.table(SALE_ROLLUP.slot)
  const slotColumns = new Set((await sql.query<{ name: string }>('SELECT "name" FROM pragma_table_info(:table)',
    { table: slotTable.replace(/^"|"$/g, '') })).map(column => column.name))
  const missing = MEASURE_NAMES.filter(name => !slotColumns.has(name))

  for (const name of missing) await sql.exec(`ALTER TABLE ${slotTable} ADD COLUMN "${name}" INTEGER NOT NULL DEFAULT 0`)
  // Running totals per status (all time): kept by difference when slots are rebuilt.
  const hadTotals = (await sql.query('SELECT 1 AS "x" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name',
    { name: sql.table(SALE_ROLLUP.total).replace(/^"|"$/g, '') })).length > 0

  await sql.exec(`CREATE TABLE IF NOT EXISTS ${sql.table(SALE_ROLLUP.total)} (
    "idStatus" TEXT NOT NULL PRIMARY KEY, "sales" INTEGER NOT NULL DEFAULT 0, ${measureColumns}, "units" INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`)
  // An upgraded install has slots without the new measures and no running totals: rebuild it all
  // (until then every read takes the dirty slots live, so figures stay exact).
  if (missing.length || !hadTotals || !hadProducts) await resetSaleRollup(sql)
}

/** Empties the rollup and marks every slot holding a sale as dirty: the next refresh rebuilds it all. */
export async function resetSaleRollup (sql: SqlPort): Promise<void> {
  for (const table of [SALE_ROLLUP.slot, SALE_ROLLUP.category, SALE_ROLLUP.product, SALE_ROLLUP.total, SALE_ROLLUP.dirty]) await sql.exec(`DELETE FROM ${sql.table(table)}`)
  await markAllSlotsDirty(sql)
}

/** Marks every slot holding a sale as dirty: the next refresh rebuilds the whole rollup. */
export async function markAllSlotsDirty (sql: SqlPort): Promise<void> {
  await sql.exec(`INSERT OR IGNORE INTO ${sql.table(SALE_ROLLUP.dirty)} ("slot")
    SELECT DISTINCT ${slotOf('"createdAtMs"')} FROM ${sql.table('sale_index')}`)
}

const BATCH = 400

async function insertRows (sql: SqlPort, table: string, columns: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | bigint>>): Promise<void> {
  for (let start = 0; start < rows.length; start += BATCH) {
    const chunk = rows.slice(start, start + BATCH)
    const params: Record<string, unknown> = {}
    const values = chunk.map((row, r) => `(${row.map((value, c) => {
      const name = `v${r}_${c}`

      params[name] = typeof value === 'bigint' ? value.toString() : value

      return typeof value === 'bigint' ? `CAST(:${name} AS INTEGER)` : `:${name}`
    }).join(',')})`)

    await sql.exec(`INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(',')}) VALUES ${values.join(',')}`, params)
  }
}

interface Pending { slot: number, rev: number }

async function pendingSlots (sql: ReadPort, maxSlots: number): Promise<Pending[]> {
  return (await sql.query<{ slot: number | string, rev: number | string }>(
    `SELECT "slot", "rev" FROM ${sql.table(SALE_ROLLUP.dirty)} ORDER BY "slot" LIMIT ${Math.trunc(maxSlots)}`))
    .map(row => ({ slot: Number(row.slot), rev: Number(row.rev) }))
}

interface ComputedSlots { totals: SlotTotals[], categories: CategoryTotals[], products: ProductSlotTotals[] }

async function computeSlots (sql: ReadPort, slots: readonly number[]): Promise<ComputedSlots> {
  const windows = slotWindows(slots)
  // Products only once their table exists (installed by its migration); until then they are read live.
  const products = await hasRollup(sql, SALE_ROLLUP.product) ? await liveProducts(sql, windows) : []

  return { totals: await liveSlots(sql, windows), categories: await liveCategories(sql, windows), products }
}

/**
 * Writes the computed slots whose revision is still the one read before computing, and clears
 * them. Must run in a write transaction (`sql` bound to it): no sale commits in between, so a slot
 * changed after its computation keeps its mark and is computed again later.
 */
async function applySlots (sql: SqlPort, pending: readonly Pending[], computed: ComputedSlots): Promise<number> {
  if (!pending.length) return 0
  const current = new Map((await sql.query<{ slot: number | string, rev: number | string }>(
    `SELECT "slot", "rev" FROM ${sql.table(SALE_ROLLUP.dirty)} WHERE "slot" IN (${pending.map(p => p.slot).join(',')})`))
    .map(row => [Number(row.slot), Number(row.rev)]))
  const kept = new Set(pending.filter(p => current.get(p.slot) === p.rev).map(p => p.slot))

  if (!kept.size) return 0
  const list = [...kept].join(',')
  const columns = ['sales', ...MEASURE_NAMES, 'units']
  // Running totals: take out what these slots held, put in what they hold now (same transaction).
  const shiftTotals = async (sign: '' | '-'): Promise<void> => {
    await sql.exec(`INSERT INTO ${sql.table(SALE_ROLLUP.total)} ("idStatus", ${columns.map(c => `"${c}"`).join(', ')})
      SELECT "idStatus", ${columns.map(c => `${sign}SUM("${c}")`).join(', ')} FROM ${sql.table(SALE_ROLLUP.slot)}
      WHERE "slot" IN (${list}) GROUP BY "idStatus"
      ON CONFLICT ("idStatus") DO UPDATE SET ${columns.map(c => `"${c}" = "${c}" + excluded."${c}"`).join(', ')}`)
  }

  await shiftTotals('-')
  await sql.exec(`DELETE FROM ${sql.table(SALE_ROLLUP.slot)} WHERE "slot" IN (${list})`)
  await sql.exec(`DELETE FROM ${sql.table(SALE_ROLLUP.category)} WHERE "slot" IN (${list})`)
  const withProducts = await hasRollup(sql, SALE_ROLLUP.product)

  if (withProducts) await sql.exec(`DELETE FROM ${sql.table(SALE_ROLLUP.product)} WHERE "slot" IN (${list})`)
  await insertRows(sql, sql.table(SALE_ROLLUP.slot), ['slot', 'idStatus', ...columns],
    computed.totals.filter(t => kept.has(t.slot))
      .map(t => [t.slot, t.idStatus, t.sales, ...MEASURE_NAMES.map(name => t[name]), t.units]))
  await shiftTotals('')
  await insertRows(sql, sql.table(SALE_ROLLUP.category), ['slot', 'idStatus', 'categoryId', 'netMinor', 'units'],
    computed.categories.filter(c => kept.has(c.slot)).map(c => [c.slot, c.idStatus, c.categoryId, c.netMinor, c.units]))
  if (withProducts) await insertRows(sql, sql.table(SALE_ROLLUP.product), ['productId', 'slot', 'idStatus', 'units', 'grossMinor', 'netMinor'],
    computed.products.filter(c => kept.has(c.slot)).map(c => [c.productId, c.slot, c.idStatus, c.units, c.grossMinor, c.netMinor]))
  await sql.exec(`DELETE FROM ${sql.table(SALE_ROLLUP.dirty)} WHERE "slot" IN (${list})`)

  return kept.size
}

/** Recomputes up to `maxSlots` dirty slots inside the caller's write transaction (migrations). */
export async function refreshSaleRollup (sql: SqlPort, maxSlots = 50_000): Promise<number> {
  const pending = await pendingSlots(sql, maxSlots)

  if (!pending.length) return 0

  return await applySlots(sql, pending, await computeSlots(sql, pending.map(p => p.slot)))
}

/**
 * Brings the tenant's rollup up to date before a read (at most `maxSlots` slots per call; the rest
 * stays dirty and is read live). The totals are computed OUTSIDE the write lock, so sales are not
 * held while slots are rebuilt; the write transaction only swaps the rows of the slots whose
 * revision did not change. Reads are exact without this; it only keeps them fast.
 */
export async function syncSaleRollup (db: Sequelize, idStore: string, maxSlots = 5_000): Promise<number> {
  const read = sequelizeSqlPort(idStore, null, db)

  if (!await hasRollup(read)) return 0
  const pending = await pendingSlots(read, maxSlots)

  if (!pending.length) return 0
  const computed = await computeSlots(read, pending.map(p => p.slot))

  return await db.transaction(async transaction => await applySlots(sequelizeSqlPort(idStore, transaction, db), pending, computed))
}

/** Steps of syncSaleRollup, exposed for the concurrency tests only. */
export const saleRollupSteps = { pendingSlots, computeSlots, applySlots, liveSlots, liveCategories, liveProducts, slotWindows }
