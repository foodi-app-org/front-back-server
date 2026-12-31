import { normalizeOffsetParams, offsetPageMeta } from '@shared/infrastructure/persistence/generic-service/pagination/offsetPaginator'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'

import { rollupStatusCounts, rollupStatusSlots } from '../../../sales/infrastructure/persistence/sale-rollup'
import {
  SALE_BOARD_MAX_PAGE_SIZE, type SaleBoardCount, type SaleBoardFilter, type SaleBoardPage, type SaleBoardPageRequest,
  type SaleBoardScope, type SaleBoardSort, type SaleRefundMark, UNCLASSIFIED_BOARD_COLUMN
} from '../../domain/sales-board'
import {
 CORRECTED_BOARD_COLUMN, DERIVED_BOARD_COLUMNS, ORDER_STATE_CONCLUDED, REFUNDED_BOARD_COLUMN
} from '../../domain/services/order-board-policy'
import { BOARD_RANK_SCALE } from '../../domain/services/order-board-rank'
import {
 SALE_SLOT_MS, salePartitionKeys, salePartitionTables
} from './sale-history.views'

/**
 * Paged reads of the orders board over the light sale history (ADR-P10/P11).
 *
 * Every filter, the board column, the order and the page bounds run in SQL over the global
 * `sale_index` (one row per sale, every quarter), so a page is global across the quarterly
 * partitions: the same sale never shows twice and none is skipped when a page spans two
 * quarters. Only the rows of the page are then read from their own partition (headers by
 * `saleNo`), and only partitions that intersect the requested range are touched.
 *
 * Board column of a sale (same rule as `boardColumnOf`): REFUNDED when fully refunded (CORRECTED when a correction replaced it), else its
 * operational position `COALESCE(boardStatusId, idStatus)`. Fully refunded sales come from the
 * refunds (few), never from scanning the sales.
 *
 * Order inside a column: MANUAL = the manual key desc (boardRank, else createdAt, see
 * order-board-rank.ts; the column's date range is read from the board index and sorted, like the
 * amount orders), NEWEST = createdAt desc, OLDEST = createdAt asc, AMOUNT_* = the amount the
 * board shows (settled net for concluded sales, order net otherwise); ties always by createdAt
 * desc then saleId desc, so paging is deterministic. Several columns (list layout) are paged in
 * board order, one column after the other, each with its own bounded query.
 */

type ReadPort = Pick<SqlPort, 'query' | 'table' | 'dialect'>

const EFFECTIVE = 'COALESCE(i."boardStatusId", i."idStatus")'

/**
 * Board index of sale_index: (board position, createdAt, saleId). A column is one range of it, read
 * in createdAt order; its count and any page are index reads, without sorting the column.
 */
export const saleBoardIndexName = (schemaName: string): string => `six_${schemaName.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}_board`
export const saleBoardIndexSql = (table: string, index: string): string =>
  `CREATE INDEX IF NOT EXISTS "${index}" ON ${table} ((COALESCE("boardStatusId", "idStatus")), "createdAtMs", "saleId")`
/** Sales moved on the board (boardStatusId set): few rows, read to correct the rollup counts. */
export const saleMovedIndexSql = (table: string, index: string): string =>
  `CREATE INDEX IF NOT EXISTS "${index}" ON ${table} ("createdAtMs") WHERE "boardStatusId" IS NOT NULL`

const literal = (value: string): string => `'${value.replace(/'/g, '\'\'')}'`

/** Refund marks as a CTE (inline literals: no bind-variable limit; ids come from the database). */
function marksCte (marks: readonly SaleRefundMark[]): string {
  const rows = marks.length
    ? marks.map(m => `(${literal(m.saleId)}, ${m.fullyRefunded ? 1 : 0}, ${m.refundPending ? 1 : 0}, ${m.corrected ? 1 : 0}, ${BigInt(m.confirmedRefundMinor).toString()})`).join(', ')
    : '(NULL, 0, 0, 0, 0)'

  return `rf("saleId", "fully", "pending", "corrected", "refundedMinor") AS (VALUES ${rows})`
}

/** Below `seekMinOffset` a plain OFFSET is cheaper than computing the slot counts (tests lower it). */
export const saleBoardTuning = { seekMinOffset: 2000 }

const FULLY = 'i."saleId" IN (SELECT rf."saleId" FROM rf WHERE rf."fully" = 1)'
/** Fully refunded sales of one derived column: customer refunds, or versions a correction replaced. */
const derived = (corrected: 0 | 1): string => `i."saleId" IN (SELECT rf."saleId" FROM rf WHERE rf."fully" = 1 AND rf."corrected" = ${corrected})`

function baseWhere (port: ReadPort, filter: SaleBoardFilter, params: Record<string, unknown>): string {
  const where = ['i."createdAtMs" >= :fromMs', 'i."createdAtMs" <= :toMs']

  params.fromMs = filter.fromMs
  params.toMs = filter.toMs
  if (filter.search) {
    where.push(`i."pCodeRef" ${port.dialect === 'postgres' ? 'ILIKE' : 'LIKE'} :search`)
    params.search = `%${filter.search}%`
  }
  if (filter.channel !== undefined && filter.channel !== null) { where.push('i."channel" = :channel'); params.channel = filter.channel }
  if (filter.tableId) { where.push('i."tableId" = :tableId'); params.tableId = filter.tableId }

  return where.join(' AND ')
}

/** Predicate of one board column. */
function columnWhere (columnId: string, statusColumns: readonly string[], params: Record<string, unknown>): string {
  if (columnId === REFUNDED_BOARD_COLUMN) return derived(0)
  if (columnId === CORRECTED_BOARD_COLUMN) return derived(1)
  if (columnId === UNCLASSIFIED_BOARD_COLUMN) {
    if (!statusColumns.length) return `NOT ${FULLY}`
    params.statusColumns = [...statusColumns]

    return `${EFFECTIVE} NOT IN (:statusColumns) AND NOT ${FULLY}`
  }
  const key = `col_${Object.keys(params).length}`

  params[key] = columnId

  // Same expression as the board index: an index range in createdAt order.
  return `${EFFECTIVE} = :${key} AND NOT ${FULLY}`
}

/** Amount the board shows (see financeOf): settled net for concluded sales, order net otherwise. */
const AMOUNT = `CASE WHEN ty."state" = ${ORDER_STATE_CONCLUDED}
    THEN (CASE WHEN i."netTotal" IS NOT NULL THEN (CASE WHEN i."netMinor" < 0 THEN 0 ELSE i."netMinor" END)
               WHEN i."grossMinor" - i."discountMinor" < 0 THEN 0 ELSE i."grossMinor" - i."discountMinor" END)
         - COALESCE((SELECT rf."refundedMinor" FROM rf WHERE rf."saleId" = i."saleId"), 0)
    ELSE i."netMinor" END`

function orderBy (sort: SaleBoardSort): { join: string, order: string } {
  switch (sort) {
    case 'MANUAL': return { join: '', order: `COALESCE(i."boardRank", i."createdAtMs" * ${BOARD_RANK_SCALE}) DESC, i."createdAtMs" DESC, i."saleId" DESC` }
    case 'OLDEST': return { join: '', order: 'i."createdAtMs" ASC, i."saleId" ASC' }
    case 'AMOUNT_DESC':
    case 'AMOUNT_ASC':
      return {
        join: 'LEFT JOIN {types} ty ON ty."idStatus" = i."idStatus"',
        order: `${AMOUNT} ${sort === 'AMOUNT_ASC' ? 'ASC' : 'DESC'}, i."createdAtMs" DESC, i."saleId" DESC`
      }
    default: return { join: '', order: 'i."createdAtMs" DESC, i."saleId" DESC' }
  }
}

/**
 * Sales of the scope that have refunds (any status): the candidates for the refund marks. Bounded
 * by the refunds of the range, not by its sales.
 */
export async function refundedSaleReferences (port: ReadPort, idStore: string, filter: SaleBoardFilter): Promise<string[]> {
  const params: Record<string, unknown> = { store: idStore }
  const rows = await port.query<{ ref: string }>(
    `SELECT DISTINCT i."pCodeRef" AS "ref" FROM ${port.table('sale_refunds')} r
      INNER JOIN ${port.table('sale_index')} i ON i."saleId" = r."saleId"
      WHERE r."idStore" = :store AND ${baseWhere(port, filter, params)}`, params)

  return rows.map(row => String(row.ref))
}

/**
 * Sales per board position (`COALESCE(boardStatusId, idStatus)`) for the filters, before taking the
 * fully refunded ones out. Without text, channel or table filters it comes from the sale rollup
 * (per status, a few rows) corrected by the sales moved on the board (partial index, few rows);
 * otherwise one grouped read of the range.
 */
async function countsByPosition (port: ReadPort, filter: SaleBoardFilter): Promise<Map<string, number>> {
  const index = port.table('sale_index')
  const plain = !filter.search && (filter.channel === undefined || filter.channel === null) && !filter.tableId
  const byStatus = plain ? await rollupStatusCounts(port, { fromMs: filter.fromMs, toMs: filter.toMs + 1 }) : null

  if (byStatus) {
    const params: Record<string, unknown> = {}
    const moved = await port.query<{ idStatus: string, boardStatusId: string, n: number | string }>(
      `SELECT i."idStatus", i."boardStatusId", COUNT(*) AS "n" FROM ${index} i
        WHERE i."boardStatusId" IS NOT NULL AND ${baseWhere(port, filter, params)} GROUP BY i."idStatus", i."boardStatusId"`, params)

    for (const row of moved) {
      if (row.boardStatusId === row.idStatus) continue
      const n = Number(row.n ?? 0)

      byStatus.set(row.idStatus, (byStatus.get(row.idStatus) ?? 0) - n)
      byStatus.set(row.boardStatusId, (byStatus.get(row.boardStatusId) ?? 0) + n)
    }

    return byStatus
  }
  const params: Record<string, unknown> = {}
  const rows = await port.query<{ position: string, n: number | string }>(
    `SELECT ${EFFECTIVE} AS "position", COUNT(*) AS "n" FROM ${index} i WHERE ${baseWhere(port, filter, params)} GROUP BY ${EFFECTIVE}`, params)

  return new Map(rows.map(row => [String(row.position), Number(row.n ?? 0)]))
}

/**
 * Exact count per board column (and the unclassified rest) for the filters, plus how many of them
 * have a refund pending. Fully refunded sales leave their position for REFUNDED (CORRECTED when a correction
 * replaced them); both adjustments read only the sales with refund marks.
 */
export async function countSaleBoard (port: ReadPort, scope: SaleBoardScope): Promise<{ columns: SaleBoardCount[], unclassified: SaleBoardCount }> {
  const statusColumns = scope.columns.filter(id => !DERIVED_BOARD_COLUMNS.includes(id))
  const known = new Set(statusColumns)
  const columnOf = (position: string): string => known.has(position) ? position : UNCLASSIFIED_BOARD_COLUMN
  const counts = new Map<string, number>()
  const add = (column: string, n: number): void => { counts.set(column, (counts.get(column) ?? 0) + n) }

  for (const [position, n] of await countsByPosition(port, scope.filter)) add(columnOf(position), n)

  const pending = new Map<string, number>()
  const markIds = scope.marks.filter(m => m.fullyRefunded || m.refundPending).map(m => m.saleId)

  if (markIds.length) {
    const marks = new Map(scope.marks.map(m => [m.saleId, m]))
    const params: Record<string, unknown> = { markIds }
    const rows = await port.query<{ saleId: string, position: string }>(
      `SELECT i."saleId", ${EFFECTIVE} AS "position" FROM ${port.table('sale_index')} i
        WHERE i."saleId" IN (:markIds) AND ${baseWhere(port, scope.filter, params)}`, params)

    for (const row of rows) {
      const mark = marks.get(String(row.saleId))!
      let column = columnOf(String(row.position))

      if (mark.fullyRefunded) {
        add(column, -1)
        column = mark.corrected ? CORRECTED_BOARD_COLUMN : REFUNDED_BOARD_COLUMN
        add(column, 1)
      }
      if (mark.refundPending) pending.set(column, (pending.get(column) ?? 0) + 1)
    }
  }
  const of = (columnId: string): SaleBoardCount => ({ columnId, count: counts.get(columnId) ?? 0, refundPending: pending.get(columnId) ?? 0 })

  return { columns: scope.columns.map(of), unclassified: of(UNCLASSIFIED_BOARD_COLUMN) }
}

const plainFilter = (filter: SaleBoardFilter): boolean =>
  !filter.search && (filter.channel === undefined || filter.channel === null) && !filter.tableId

/**
 * Exact sales per 15-minute slot of one status column, for the plain filters only: the rollup per
 * status and slot, minus/plus the sales moved on the board (partial index, few rows), minus the
 * fully refunded ones (refund marks). Null when it cannot be exact (filters, special columns, no rollup).
 */
async function columnSlots (port: ReadPort, scope: SaleBoardScope, columnId: string): Promise<Map<number, number> | null> {
  if (DERIVED_BOARD_COLUMNS.includes(columnId) || columnId === UNCLASSIFIED_BOARD_COLUMN || !plainFilter(scope.filter)) return null
  const slots = await rollupStatusSlots(port, { fromMs: scope.filter.fromMs, toMs: scope.filter.toMs + 1 }, columnId)

  if (!slots) return null
  const add = (createdAtMs: number, n: number): void => {
    const slot = Math.floor(createdAtMs / SALE_SLOT_MS)

    slots.set(slot, (slots.get(slot) ?? 0) + n)
  }
  const params: Record<string, unknown> = { columnId }
  const moved = await port.query<{ createdAtMs: number | string, idStatus: string, boardStatusId: string }>(
    `SELECT i."createdAtMs", i."idStatus", i."boardStatusId" FROM ${port.table('sale_index')} i
      WHERE i."boardStatusId" IS NOT NULL AND i."boardStatusId" <> i."idStatus" AND ${baseWhere(port, scope.filter, params)}
        AND (i."idStatus" = :columnId OR i."boardStatusId" = :columnId)`, params)

  for (const row of moved) add(Number(row.createdAtMs), row.boardStatusId === columnId ? 1 : -1)
  const fully = scope.marks.filter(m => m.fullyRefunded).map(m => m.saleId)

  if (fully.length) {
    const refunded = { ...params, fully }
    const rows = await port.query<{ createdAtMs: number | string }>(
      `SELECT i."createdAtMs" FROM ${port.table('sale_index')} i
        WHERE i."saleId" IN (:fully) AND ${EFFECTIVE} = :columnId AND ${baseWhere(port, scope.filter, refunded)}`, refunded)

    for (const row of rows) add(Number(row.createdAtMs), -1)
  }

  return slots
}

/**
 * Seek bound for [offset, ...) in NEWEST/OLDEST order: the slot where the offset falls and how many
 * of the column's sales of that slot come before it. Null if the slot counts do not add up to the
 * column count (never guess: the caller then pages the plain way).
 */
function seek (slots: ReadonlyMap<number, number>, size: number, offset: number, newest: boolean): { slot: number, skip: number } | null {
  let total = 0

  for (const n of slots.values()) total += n
  if (total !== size) return null
  const order = [...slots.keys()].sort((a, b) => newest ? b - a : a - b)
  let before = 0

  for (const slot of order) {
    const n = slots.get(slot) ?? 0

    if (before + n > offset) return { slot, skip: offset - before }
    before += n
  }

  return null
}

/** The same order read from the other end (every term flipped, tie-break included). */
const reversed = (order: string): string => order.replace(/\b(ASC|DESC)\b/g, dir => dir === 'ASC' ? 'DESC' : 'ASC')

/**
 * saleIds of [offset, offset + limit) of one column. `size` is the column's exact count. Deep
 * pages never step over hundreds of thousands of index entries:
 * - NEWEST/OLDEST with plain filters seek the 15-minute slot holding the offset (rollup counts)
 *   and only skip within it;
 * - otherwise, past the middle, the slice is read from the other end with the order flipped.
 */
async function columnSlice (port: ReadPort, scope: SaleBoardScope, columnId: string, sort: SaleBoardSort, offset: number, limit: number, size: number): Promise<string[]> {
  const take = Math.max(0, Math.min(limit, size - offset))

  if (!take) return []
  const statusColumns = scope.columns.filter(id => !DERIVED_BOARD_COLUMNS.includes(id))
  const { join, order } = orderBy(sort)
  // The seek narrows the range itself (one bound per side): an extra createdAtMs condition would be
  // applied as a filter while SQLite walks the index from the original bound.
  const read = async (skip: number, flipped: boolean, filter: SaleBoardFilter = scope.filter): Promise<string[]> => {
    const params: Record<string, unknown> = { limit: take, offset: skip }
    const rows = await port.query<{ saleId: string }>(
      `WITH ${marksCte(scope.marks)}
        SELECT i."saleId" FROM ${port.table('sale_index')} i ${join.replace('{types}', port.table('order_status_types'))}
        WHERE ${baseWhere(port, filter, params)} AND ${columnWhere(columnId, statusColumns, params)}
        ORDER BY ${flipped ? reversed(order) : order} LIMIT :limit OFFSET :offset`, params)
    const ids = rows.map(row => String(row.saleId))

    return flipped ? ids.reverse() : ids
  }

  if (offset >= saleBoardTuning.seekMinOffset && (sort === 'NEWEST' || sort === 'OLDEST')) {
    const slots = await columnSlots(port, scope, columnId)
    const at = slots ? seek(slots, size, offset, sort === 'NEWEST') : null

    if (at) {
      const filter = sort === 'NEWEST'
        ? { ...scope.filter, toMs: Math.min(scope.filter.toMs, (at.slot + 1) * SALE_SLOT_MS - 1) }
        : { ...scope.filter, fromMs: Math.max(scope.filter.fromMs, at.slot * SALE_SLOT_MS) }

      return await read(at.skip, false, filter)
    }
  }
  const fromEnd = offset > size / 2

  return await read(fromEnd ? Math.max(0, size - offset - take) : offset, fromEnd)
}

/**
 * Board rows of the given sales, in the given order: index fields from sale_index, header fields
 * from each sale's own partition (only the partitions of the range that hold a row of the page).
 */
async function hydrate (port: ReadPort, idStore: string, scope: SaleBoardScope, saleIds: readonly string[]): Promise<Array<Record<string, unknown>>> {
  if (!saleIds.length) return []
  const index = await port.query<Record<string, unknown>>(
    `SELECT i."saleId", i."idStatus", i."boardStatusId", i."pCodeRef", i."pSState", i."tableId", i."partitionKey", i."saleNo",
        i."createdAtMs", i."updatedAtMs", ost."name" AS "status"
      FROM ${port.table('sale_index')} i
      LEFT JOIN ${port.table('order_status_types')} ost ON ost."idStatus" = COALESCE(i."boardStatusId", i."idStatus")
      WHERE i."saleId" IN (:saleIds)`, { saleIds: [...saleIds] })
  const byKey = new Map<string, number[]>()

  for (const row of index) {
    const list = byKey.get(String(row.partitionKey)) ?? []

    list.push(Number(row.saleNo))
    byKey.set(String(row.partitionKey), list)
  }
  // Only keys of partitions that intersect the range (a row outside it would be a routing bug).
  const inRange = new Set(await salePartitionKeys(port as SqlPort, { fromMs: scope.filter.fromMs, toMs: scope.filter.toMs + 1 }))
  const headers = new Map<string, Record<string, unknown>>()

  for (const part of await salePartitionTables(port as SqlPort, [...byKey.keys()].filter(key => inRange.has(key)))) {
    const rows = await port.query<Record<string, unknown>>(
      `SELECT "saleId", "tableNameSnapshot", "tableSectionSnapshot", "tableSessionId", "totalProductsPrice",
          "discountType", "discountValue", "discountAmount", "netTotal"
        FROM ${part.sale} WHERE "saleNo" IN (:saleNos)`, { saleNos: byKey.get(part.key) })

    for (const row of rows) headers.set(String(row.saleId), row)
  }
  const byId = new Map(index.map(row => [String(row.saleId), row]))
  const out: Array<Record<string, unknown>> = []

  for (const saleId of saleIds) {
    const i = byId.get(saleId)
    const s = headers.get(saleId)

    if (!i || !s) continue
    const createdAt = new Date(Number(i.createdAtMs))
    const updatedAt = new Date(Number(i.updatedAtMs ?? i.createdAtMs))

    out.push({
      status: i.status ?? null,
      stPId: i.saleId, idStatus: i.idStatus, boardStatusId: i.boardStatusId ?? null, pCodeRef: i.pCodeRef, pSState: i.pSState, idStore,
      tableId: i.tableId ?? null, tableNameSnapshot: s.tableNameSnapshot ?? null, tableSectionSnapshot: s.tableSectionSnapshot ?? null,
      tableSessionId: s.tableSessionId ?? null,
      totalProductsPrice: s.totalProductsPrice ?? 0,
      discountType: s.discountType ?? null, discountValue: s.discountValue ?? null, discountAmount: s.discountAmount ?? null,
      netTotal: s.netTotal ?? s.totalProductsPrice ?? 0,
      createdAt, pDatCre: createdAt, updatedAt, pDatMod: updatedAt
    })
  }

  return out
}

/**
 * One page over a set of columns, global across partitions. The columns are walked in board order
 * (unclassified last) using their exact counts, so each column is read with its own bounded
 * LIMIT/OFFSET and the page never materializes more than `pageSize` sales.
 */
export async function saleBoardPage (
  port: ReadPort,
  idStore: string,
  scope: SaleBoardScope,
  counts: ReadonlyMap<string, number>,
  request: SaleBoardPageRequest & { sort: SaleBoardSort, pageSize: number }
): Promise<SaleBoardPage> {
  const { pageSize, currentPage, offset } = normalizeOffsetParams(request.page, Math.min(request.pageSize, SALE_BOARD_MAX_PAGE_SIZE))
  const order = [...scope.columns, UNCLASSIFIED_BOARD_COLUMN]
  const wanted = request.columnIds.length ? new Set(request.columnIds) : new Set(order)
  const groups = order.filter(id => wanted.has(id))
  const total = groups.reduce((sum, id) => sum + (counts.get(id) ?? 0), 0)
  const saleIds: string[] = []
  let skip = offset

  for (const columnId of groups) {
    if (saleIds.length >= pageSize) break
    const size = counts.get(columnId) ?? 0

    if (skip >= size) { skip -= size; continue }
    const sort = request.sort === 'MANUAL' && scope.dateOrderColumns?.has(columnId) ? 'NEWEST' : request.sort

    saleIds.push(...await columnSlice(port, scope, columnId, sort, skip, pageSize - saleIds.length, size))
    skip = 0
  }

  return { columnIds: groups, pagination: offsetPageMeta(total, pageSize, currentPage), rows: await hydrate(port, idStore, scope, saleIds) }
}

/** SalesBoardReader over a tenant SQL port (see application/get-sales-board). */
export const sqlSalesBoardReader = (port: ReadPort, idStore: string) => ({
  refundedReferences: (filter: SaleBoardFilter) => refundedSaleReferences(port, idStore, filter),
  count: (scope: SaleBoardScope) => countSaleBoard(port, scope),
  page: (scope: SaleBoardScope, counts: ReadonlyMap<string, number>, request: SaleBoardPageRequest & { sort: SaleBoardSort, pageSize: number }) =>
    saleBoardPage(port, idStore, scope, counts, request)
})
