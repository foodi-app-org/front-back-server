import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { QueryTypes } from 'sequelize'

/**
 * Read projections of the light sale history with the column names the reporting, tax, refund,
 * stock and dashboard queries were written against. They are SQL subqueries over the current
 * partitions (one today), not stored tables: nothing is duplicated.
 *
 * Purpose: move every adapter off the former tables in one step (ADR-P10, no legacy data) by
 * changing only its FROM clauses. Hot queries are then rewritten against the native columns
 * (`createdAtMs`, `saleNo`) as they are optimized; this file shrinks as that happens.
 *
 * `createdAt` is projected in the former stored text format ('YYYY-MM-DD HH:MM:SS.SSS +00:00',
 * UTC), so existing range comparisons keep their meaning. Such comparisons cannot use the index on
 * `createdAtMs`: acceptable at current volumes, listed for rewrite in the checklist.
 * SQLite only, like the cut-over migration.
 */
export interface SaleHistoryViews {
  orders: string
  carts: string
  sold: string
  extrasSold: string
  optionalsSold: string
  subOptionalsSold: string
  taxLines: string
  boardHistory: string
  /**
   * One row per sale from `sale_index` only (no partition is read): id, reference, current status,
   * date, channel, table and net. For joins that only need a sale's status or reference (refunds →
   * sale): through `orders` they scan every quarter's headers; here they are a primary-key lookup.
   */
  saleIndex: string
}

/**
 * Milliseconds of a bound instant ('YYYY-MM-DD HH:MM:SS.SSS +00:00', ISO with 'Z' or without zone = UTC),
 * evaluated once per query. Range filters compare it with "createdAtMs" so they use the partitions'
 * indexes through the projections; comparing the projected text "createdAt" scans every sale.
 */
export const msOf = (param: string): string => `CAST(round((julianday(${param}) - 2440587.5) * 86400000) AS INTEGER)`
const TEXT_AT = (ms: string): string => `strftime('%Y-%m-%d %H:%M:%f +00:00', ${ms} / 1000.0, 'unixepoch')`

/** The projections' text "createdAt" of an epoch-ms column (same format, for queries over physical tables). */
export const saleTimestampSql = TEXT_AT

const union = (parts: string[], empty: string): string => `(${parts.length ? parts.join(' UNION ALL ') : empty})`

/** Sales created in [fromMs, toMs): only those quarters, each arm filtered by its sale's date index. */
export interface SaleViewRange { fromMs: number, toMs: number }

export async function saleHistoryViews (sql: SqlPort, idStore: string, range?: SaleViewRange): Promise<SaleHistoryViews> {
  if (range && !(Number.isSafeInteger(range.fromMs) && Number.isSafeInteger(range.toMs))) throw new Error('Rango de ventas inválido')
  const keys = (await partitionRouter.forRange(sql, 'sale', range ? new Date(range.fromMs) : null, range ? new Date(range.toMs) : null))
    .map(table => table.partitionKey)
  // Inside each arm, so SQLite reads the quarter's createdAtMs index instead of filtering the union.
  const within = range ? ` WHERE s."createdAtMs" >= ${range.fromMs} AND s."createdAtMs" < ${range.toMs}` : ''
  const store = `'${idStore.replace(/'/g, '\'\'')}'`
  const index = sql.table('sale_index')
  const per = async (build: (t: (logical: string) => Promise<string>) => Promise<string>): Promise<string[]> =>
    Promise.all(keys.map(key => build(async logical => String(await partitionRouter.forKey(sql, logical, key)))))
  const orders = await per(async t => `SELECT s."saleId" AS "stPId", s."clientId" AS "id", ${store} AS "idStore", i."idStatus", i."boardStatusId", i."pSState",
      s."pCodeRef", s."shoppingCartRefCode", s."tableId", s."tableSessionId", s."tableNameSnapshot", s."tableSectionSnapshot", s."locationUser",
      s."totalProductsPrice", NULL AS "discount", s."discountType", s."discountValue", s."discountAmount", s."discountAppliedBy", s."netTotal",
      s."valueDelivery", s."tip", s."change", s."taxEngineVersion", s."taxIncludedTotal", s."taxAddedTotal", s."taxDeliveryTotal", s."taxDeliveryCode",
      s."payId", s."pickUp", s."channel", ${TEXT_AT('s."createdAtMs"')} AS "createdAt", ${TEXT_AT('i."updatedAtMs"')} AS "updatedAt",
      s."createdAtMs", s."saleNo"
    FROM ${await t('sale')} s JOIN ${index} i ON i."saleId" = s."saleId"${within}`)
  const carts = await per(async t => `SELECT l."lineId" AS "shoppingCartId", s."clientId" AS "id", l."sellerId" AS "idUser", l."unitPrice" AS "priceProduct",
      l."lineId" AS "pId", ${store} AS "idStore", s."shoppingCartRefCode", NULL AS "discountCartProduct", l."comments", l."refCodePid",
      l."quantity" AS "cantProducts", l."free", 1 AS "sState", ${TEXT_AT('s."createdAtMs"')} AS "createdAt", ${TEXT_AT('s."createdAtMs"')} AS "updatedAt"
    FROM ${await t('sale_line')} l JOIN ${await t('sale')} s ON s."saleNo" = l."saleNo"${within}`)
  const sold = await per(async t => `SELECT l."lineId" AS "pId", ${store} AS "idStore", l."categoryId" AS "carProId", l."name" AS "pName", l."code" AS "pCode",
      l."catalogPrice" AS "ProPrice", l."vat", l."taxCode", l."priceIncludesTax", l."itemType", l."quantity" AS "ProQuantity", l."free", l."discount",
      l."barcode" AS "ProBarCode", l."productId" AS "optionalProductId", s."pCodeRef", l."taxRate", l."taxIncluded", l."taxBase", l."taxAmount",
      l."taxKind", l."taxAmountPerUnit", l."eaId", l."taxFamily", l."taxDianCode", l."taxSource", 1 AS "pState",
      NULL AS "ProImage", NULL AS "ProDescription",
      ${TEXT_AT('s."createdAtMs"')} AS "createdAt", ${TEXT_AT('s."createdAtMs"')} AS "updatedAt"
    FROM ${await t('sale_line')} l JOIN ${await t('sale')} s ON s."saleNo" = l."saleNo"${within}`)
  const extrasSold = await per(async t => `SELECT CAST(e."extraNo" AS TEXT) AS "exPid", l."lineId" AS "pId", ${store} AS "idStore", 1 AS "exState",
      e."name" AS "extraName", e."required", e."unitPrice" AS "extraPrice", e."extraId" AS "originalExPid", s."pCodeRef", e."quantity",
      ${TEXT_AT('s."createdAtMs"')} AS "createdAt"
    FROM ${await t('sale_line_extra')} e JOIN ${await t('sale_line')} l ON l."lineNo" = e."lineNo" JOIN ${await t('sale')} s ON s."saleNo" = l."saleNo"${within}`)
  const optionalsSold = await per(async t => `SELECT CAST(o."optionalNo" AS TEXT) AS "opExPid", l."lineId" AS "pId", ${store} AS "idStore",
      o."name" AS "OptionalProName", o."code", o."maxChoices" AS "numbersOptionalOnly", o."minChoices" AS "numbersOptionalMin", 1 AS "state",
      o."required", o."optionalId" AS "originalExtraId", s."pCodeRef", ${TEXT_AT('s."createdAtMs"')} AS "createdAt"
    FROM ${await t('sale_line_optional')} o JOIN ${await t('sale_line')} l ON l."lineNo" = o."lineNo" JOIN ${await t('sale')} s ON s."saleNo" = l."saleNo"${within}`)
  const subOptionalsSold = await per(async t => `SELECT CAST(c."subOptionalNo" AS TEXT) AS "opSubExPid", l."lineId" AS "pId", ${store} AS "idStore",
      CAST(c."optionalNo" AS TEXT) AS "opExPid", c."name" AS "OptionalSubProName", c."groupCode" AS "exCodeOptionExtra", c."code" AS "exCode", 1 AS "state",
      c."subOptionalId" AS "optionalSubExtraId", s."pCodeRef", ${TEXT_AT('s."createdAtMs"')} AS "createdAt"
    FROM ${await t('sale_line_sub_optional')} c JOIN ${await t('sale_line_optional')} o ON o."optionalNo" = c."optionalNo"
      JOIN ${await t('sale_line')} l ON l."lineNo" = o."lineNo" JOIN ${await t('sale')} s ON s."saleNo" = l."saleNo"${within}`)
  const taxLines = await per(async t => `SELECT s."saleId" || ':' || x."taxCode" || ':' || x."taxKind" || ':' || x."rate" AS "id", ${store} AS "idStore",
      s."saleId", s."pCodeRef", x."taxCode", x."taxKind", x."rate", x."base", x."tax", x."lineCount", x."eaId", x."family", x."dianCode",
      ${TEXT_AT('s."createdAtMs"')} AS "createdAt"
    FROM ${await t('sale_tax')} x JOIN ${await t('sale')} s ON s."saleNo" = x."saleNo"${within}`)
  const boardHistory = await per(async t => `SELECT CAST(h."moveNo" AS TEXT) AS "id", ${store} AS "idStore", s."saleId" AS "stPId", s."pCodeRef",
      h."fromStatusId", h."toStatusId", h."movedBy", ${TEXT_AT('h."atMs"')} AS "createdAt"
    FROM ${await t('sale_board_history')} h JOIN ${await t('sale')} s ON s."saleNo" = h."saleNo"${within}`)
  // An empty projection keeps every column name, so queries stay valid for a tenant without sales.
  const none = (columns: string): string => `SELECT ${columns.split(',').map(c => `NULL AS "${c.trim()}"`).join(', ')} WHERE 0`

  return {
    orders: union(orders, none('stPId,id,idStore,idStatus,boardStatusId,pSState,pCodeRef,shoppingCartRefCode,tableId,tableSessionId,tableNameSnapshot,tableSectionSnapshot,locationUser,totalProductsPrice,discount,discountType,discountValue,discountAmount,discountAppliedBy,netTotal,valueDelivery,tip,change,taxEngineVersion,taxIncludedTotal,taxAddedTotal,taxDeliveryTotal,taxDeliveryCode,payId,pickUp,channel,createdAt,updatedAt,createdAtMs,saleNo')),
    carts: union(carts, none('shoppingCartId,id,idUser,priceProduct,pId,idStore,shoppingCartRefCode,discountCartProduct,comments,refCodePid,cantProducts,free,sState,createdAt,updatedAt')),
    sold: union(sold, none('pId,idStore,carProId,pName,pCode,ProPrice,vat,taxCode,priceIncludesTax,itemType,ProQuantity,free,discount,ProBarCode,optionalProductId,pCodeRef,taxRate,taxIncluded,taxBase,taxAmount,taxKind,taxAmountPerUnit,eaId,taxFamily,taxDianCode,taxSource,pState,ProImage,ProDescription,createdAt,updatedAt')),
    extrasSold: union(extrasSold, none('exPid,pId,idStore,exState,extraName,required,extraPrice,originalExPid,pCodeRef,quantity,createdAt')),
    optionalsSold: union(optionalsSold, none('opExPid,pId,idStore,OptionalProName,code,numbersOptionalOnly,numbersOptionalMin,state,required,originalExtraId,pCodeRef,createdAt')),
    subOptionalsSold: union(subOptionalsSold, none('opSubExPid,pId,idStore,opExPid,OptionalSubProName,exCodeOptionExtra,exCode,state,optionalSubExtraId,pCodeRef,createdAt')),
    taxLines: union(taxLines, none('id,idStore,saleId,pCodeRef,taxCode,taxKind,rate,base,tax,lineCount,eaId,family,dianCode,createdAt')),
    boardHistory: union(boardHistory, none('id,idStore,stPId,pCodeRef,fromStatusId,toStatusId,movedBy,createdAt')),
    saleIndex: `(SELECT x."saleId" AS "stPId", ${store} AS "idStore", x."pCodeRef", x."idStatus", x."createdAtMs", x."channel", x."tableId", x."netTotal", x."partitionKey", x."saleNo" FROM ${index} x)`
  }
}

/** Projections for a module that only has a quoting function for tenant tables. */
export async function saleHistoryViewsFor (idStore: string, query: SqlPort['query'], quoteTenantTable: (name: string) => string, range?: SaleViewRange): Promise<SaleHistoryViews> {
  const anchor = quoteTenantTable('sale_index')
  const sql: SqlPort = {
    query,
    exec: async (statement, params) => { await query(statement, params) },
    table: name => {
      if (!/^[a-z][a-z0-9_]{0,95}$/.test(name)) throw new Error(`Nombre de tabla inválido: ${name}`)

      return anchor.replace(/sale_index"$/, `${name}"`)
    }
  }

  return saleHistoryViews(sql, idStore, range)
}

/**
 * Units sold per sale (sum of line quantities), read from the line partition of each sale by its
 * saleNo index. For indicator cohorts: a correlated subquery over the carts projection is not pushed
 * into its UNION ALL and reads every line of every quarter for each sale.
 */
export async function soldUnitsOf (tx: { query: SqlPort['query'], table: (name: string) => string }, saleIds: readonly string[]): Promise<Map<string, number>> {
  const units = new Map<string, number>()
  const anchor = tx.table('sale_index')
  const sql: SqlPort = {
    query: tx.query.bind(tx),
    exec: async (statement, params) => { await tx.query(statement, params) },
    table: name => anchor.replace(/sale_index"$/, `${name}"`)
  }
  const CHUNK = 5000

  for (let i = 0; i < saleIds.length; i += CHUNK) {
    const located = await sql.query<{ saleId: string, partitionKey: string, saleNo: number }>(
      `SELECT "saleId", "partitionKey", "saleNo" FROM ${anchor} WHERE "saleId" IN (:ids)`, { ids: saleIds.slice(i, i + CHUNK) })
    const byKey = new Map<string, Map<number, string>>()

    for (const row of located) {
      units.set(row.saleId, 0)
      const sales = byKey.get(row.partitionKey) ?? new Map<number, string>()

      sales.set(Number(row.saleNo), row.saleId)
      byKey.set(row.partitionKey, sales)
    }
    for (const [key, sales] of byKey) {
      const lines = await partitionRouter.forKey(sql, 'sale_line', key)
      const rows = await sql.query<{ saleNo: number, units: number | string }>(
        `SELECT "saleNo", COALESCE(SUM("quantity"), 0) AS "units" FROM ${lines} WHERE "saleNo" IN (:nos) GROUP BY "saleNo"`, { nos: [...sales.keys()] })

      for (const row of rows) units.set(sales.get(Number(row.saleNo)) as string, Number(row.units))
    }
  }

  return units
}

export interface SaleInRange {
  saleId: string
  pCodeRef: string
  idStatus: string
  createdAtMs: number
  soldUnits: number
  [extra: string]: unknown
}

/**
 * Sales created in [fromMs, toMs) with one of `statusIds`, read partition by partition: only the
 * quarters that intersect the range, each from `sale_index` by its (idStatus, createdAtMs) index and
 * then the header by its integer key. Sold units are summed from the same quarter's lines by their
 * saleNo index. `select` adds expressions over the header alias `o` (e.g. ORIGINAL_MINOR_SQL).
 *
 * For high-volume period reads (trends, indicator cohorts): going through the `orders` projection
 * joins every row to sale_index by its text id and formats its date, ~40 µs per sale (a year of
 * 400 k sales: 16 s); this path avoids both.
 */
export async function salesInRange (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  range: { fromMs: number, toMs: number, statusIds: readonly string[], select?: string }
): Promise<SaleInRange[]> {
  if (!range.statusIds.length) return []
  const anchor = tx.table('sale_index')
  const sql: SqlPort = {
    query: tx.query.bind(tx),
    exec: async (statement, params) => { await tx.query(statement, params) },
    table: name => anchor.replace(/sale_index"$/, `${name}"`)
  }
  const out: SaleInRange[] = []

  for (const sale of await partitionRouter.forRange(sql, 'sale', new Date(range.fromMs), new Date(range.toMs))) {
    const lines = await partitionRouter.forKey(sql, 'sale_line', sale.partitionKey)
    const rows = await sql.query<SaleInRange>(
      `SELECT o."saleId" AS "saleId", o."pCodeRef" AS "pCodeRef", i."idStatus" AS "idStatus", o."createdAtMs" AS "createdAtMs",
          (SELECT COALESCE(SUM(l."quantity"), 0) FROM ${lines} l WHERE l."saleNo" = o."saleNo") AS "soldUnits"
          ${range.select ? `, ${range.select}` : ''}
         FROM ${anchor} i JOIN ${sale} o ON o."saleNo" = i."saleNo"
        WHERE i."idStatus" IN (:statusIds) AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs AND i."partitionKey" = :key`,
      { statusIds: [...range.statusIds], fromMs: range.fromMs, toMs: range.toMs, key: sale.partitionKey })

    for (const row of rows) out.push({ ...row, createdAtMs: Number(row.createdAtMs), soldUnits: Number(row.soldUnits) })
  }

  return out
}

/**
 * Totals per status of the sales created in [fromMs, toMs) with one of `statusIds`, in SQL, quarter
 * by quarter from sale_index (status + period index) joined to the header `o` by its integer key.
 * `where` is an extra condition over `i` (sale_index) and `o`; `sums` aggregate expressions over `o`.
 */
export async function salesTotalsInRange (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  range: { fromMs: number, toMs: number, statusIds: readonly string[], sums: string, where?: string }
): Promise<Array<Record<string, unknown> & { idStatus: string, sales: number }>> {
  if (!range.statusIds.length) return []
  const anchor = tx.table('sale_index')
  const sql: SqlPort = {
    query: tx.query.bind(tx),
    exec: async (statement, params) => { await tx.query(statement, params) },
    table: name => anchor.replace(/sale_index"$/, `${name}"`)
  }
  const out: Array<Record<string, unknown> & { idStatus: string, sales: number }> = []

  for (const sale of await partitionRouter.forRange(sql, 'sale', new Date(range.fromMs), new Date(range.toMs))) {
    const rows = await sql.query<Record<string, unknown> & { idStatus: string, sales: number | string }>(
      `SELECT i."idStatus" AS "idStatus", COUNT(*) AS "sales", ${range.sums}
         FROM ${anchor} i JOIN ${sale} o ON o."saleNo" = i."saleNo"
        WHERE i."idStatus" IN (:statusIds) AND i."partitionKey" = :key AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs
          ${range.where ? `AND ${range.where}` : ''}
        GROUP BY i."idStatus"`,
      { statusIds: [...range.statusIds], fromMs: range.fromMs, toMs: range.toMs, key: sale.partitionKey })

    for (const row of rows) out.push({ ...row, sales: Number(row.sales) })
  }

  return out
}

/**
 * Partitions a period read must visit: those holding sales created in [fromMs, toMs) and, when a
 * refund period is given, those holding the sales refunded in it (an old sale refunded now).
 */
export async function salePartitionKeys (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  scope: { fromMs?: number | null, toMs?: number | null, refundsFrom?: string | null, refundsTo?: string | null, all?: boolean }
): Promise<string[]> {
  const sql = portOf(tx)
  const keys = new Set<string>()
  const range = scope.all ? [null, null] : [scope.fromMs ?? null, scope.toMs ?? null]

  if (scope.all || range[0] !== null || range[1] !== null) {
    for (const t of await partitionRouter.forRange(sql, 'sale', range[0] === null ? null : new Date(range[0]), range[1] === null ? null : new Date(range[1]))) keys.add(t.partitionKey)
  }
  if (!scope.all && scope.refundsFrom && scope.refundsTo) {
    const rows = await tx.query<{ partitionKey: string }>(
      `SELECT DISTINCT x."partitionKey" FROM ${tx.table('sale_refunds')} r JOIN ${tx.table('sale_index')} x ON x."saleId" = r."saleId"
        WHERE r."confirmedAt" >= :refundsFrom AND r."confirmedAt" < :refundsTo`, { refundsFrom: scope.refundsFrom, refundsTo: scope.refundsTo })

    for (const row of rows) keys.add(row.partitionKey)
  }

  return [...keys].sort()
}

/** Physical tables of one partition of the light sale history, plus its key and sale_index. */
export interface SalePartitionTables {
  key: string
  index: string
  sale: string
  line: string
  extra: string
  optional: string
  subOptional: string
  tax: string
  board: string
}

/**
 * Builds one statement as the UNION ALL of `body` written once per partition over that partition's
 * physical tables. Each arm joins integer keys with the partition's own indexes; a projection over
 * every partition is a compound select that joins scan whole. `body` must return rows whose
 * aggregation by the caller is decomposable (sums, counts, min/max) and must not need rows of
 * another partition: a sale and its lines, extras, options and taxes always share its partition.
 * Partition keys are internal identifiers ([A-Za-z0-9_]); `body` may inline them. No key → `empty`.
 */
export async function perPartitionSql (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  keys: readonly string[],
  body: (p: SalePartitionTables) => string,
  empty: string
): Promise<string> {
  return unionPerPartition(await salePartitionTables(tx, keys), body, empty)
}

/** Physical tables of each partition key (see perPartitionSql). */
export async function salePartitionTables (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  keys: readonly string[]
): Promise<SalePartitionTables[]> {
  const sql = portOf(tx)
  const out: SalePartitionTables[] = []

  for (const key of keys) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`Invalid partition key: ${key}`)
    const t = async (logical: string): Promise<string> => String(await partitionRouter.forKey(sql, logical, key))

    out.push({
      key,
      index: tx.table('sale_index'),
      sale: await t('sale'),
      line: await t('sale_line'),
      extra: await t('sale_line_extra'),
      optional: await t('sale_line_optional'),
      subOptional: await t('sale_line_sub_optional'),
      tax: await t('sale_tax'),
      board: await t('sale_board_history')
    })
  }

  return out
}

/** Logical table behind each field of SalePartitionTables. */
const PARTITION_LOGICAL = {
  sale: 'sale',
  line: 'sale_line',
  extra: 'sale_line_extra',
  optional: 'sale_line_optional',
  subOptional: 'sale_line_sub_optional',
  tax: 'sale_tax',
  board: 'sale_board_history'
} as const

type PartitionTableField = keyof typeof PARTITION_LOGICAL

/**
 * Only the named physical tables of each partition key. A reader that needs the header and its lines
 * resolves two tables per key instead of salePartitionTables' seven (one registry lookup each).
 */
export async function salePartitionSubset<F extends PartitionTableField> (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  keys: readonly string[],
  fields: readonly F[]
): Promise<Array<Pick<SalePartitionTables, 'key' | 'index' | F>>> {
  const sql = portOf(tx)
  const out: Array<Pick<SalePartitionTables, 'key' | 'index' | F>> = []

  for (const key of keys) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`Invalid partition key: ${key}`)
    const tables = { key, index: tx.table('sale_index') } as Pick<SalePartitionTables, 'key' | 'index' | F>

    for (const field of fields) {
      (tables as Record<string, string>)[field] = String(await partitionRouter.forKey(sql, PARTITION_LOGICAL[field], key))
    }
    out.push(tables)
  }

  return out
}

/** Synchronous half of perPartitionSql, for SQL builders that receive the partitions resolved. */
export function unionPerPartition (
  parts: readonly SalePartitionTables[],
  body: (p: SalePartitionTables) => string,
  empty: string
): string {
  if (!parts.length) return empty

  return parts.map(part => `SELECT * FROM (${body(part)}) p`).join('\n        UNION ALL\n')
}

const portOf = (tx: { query: SqlPort['query'], table: (name: string) => string }): SqlPort => {
  const anchor = tx.table('sale_index')

  return {
    query: tx.query.bind(tx),
    exec: async (statement, params) => { await tx.query(statement, params) },
    table: name => anchor.replace(/sale_index"$/, `${name}"`)
  }
}

/** Slot width for period aggregates: every real UTC offset is a multiple of 15 minutes. */
export const SALE_SLOT_MS = 15 * 60 * 1000

/**
 * Totals of the sales created in [fromMs, toMs) with one of `statusIds`, per 15-minute slot (UTC),
 * computed in SQL quarter by quarter (same access path as salesInRange). Callers map each slot to
 * their local bucket (day/week/month in any time zone) without moving every sale to JavaScript:
 * a year has at most ~35 k slots instead of one row per sale. `sums` are aggregate expressions over
 * the header alias `o`; `units` is the per-sale units expression (lines of the same quarter).
 */
export async function salesBySlot (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  range: { fromMs: number, toMs: number, statusIds: readonly string[], sums: (units: string) => string }
): Promise<Array<Record<string, unknown> & { slotMs: number, sales: number }>> {
  if (!range.statusIds.length) return []
  const anchor = tx.table('sale_index')
  const sql: SqlPort = {
    query: tx.query.bind(tx),
    exec: async (statement, params) => { await tx.query(statement, params) },
    table: name => anchor.replace(/sale_index"$/, `${name}"`)
  }
  const out: Array<Record<string, unknown> & { slotMs: number, sales: number }> = []

  for (const sale of await partitionRouter.forRange(sql, 'sale', new Date(range.fromMs), new Date(range.toMs))) {
    const lines = await partitionRouter.forKey(sql, 'sale_line', sale.partitionKey)
    const units = `(SELECT COALESCE(SUM(l."quantity"), 0) FROM ${lines} l WHERE l."saleNo" = o."saleNo")`
    const rows = await sql.query<Record<string, unknown> & { slot: number | string, sales: number | string }>(
      `SELECT i."createdAtMs" / ${SALE_SLOT_MS} AS "slot", COUNT(*) AS "sales", ${range.sums(units)}
         FROM ${anchor} i JOIN ${sale} o ON o."saleNo" = i."saleNo"
        WHERE i."idStatus" IN (:statusIds) AND i."partitionKey" = :key AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs
        GROUP BY 1`,
      { statusIds: [...range.statusIds], fromMs: range.fromMs, toMs: range.toMs, key: sale.partitionKey })

    for (const { slot, ...row } of rows) out.push({ ...row, slotMs: Number(slot) * SALE_SLOT_MS, sales: Number(row.sales) })
  }

  return out
}

const cache = new WeakMap<object, Promise<SaleHistoryViews>>()

/**
 * Projections bound to a cash-style transaction port (`tx.table` quotes tenant tables), computed
 * once per port. The tenant id is read from the quoted name, so callers pass only their port.
 */
export function saleViewsOf (tx: { query: SqlPort['query'], table: (name: string) => string }): Promise<SaleHistoryViews> {
  let views = cache.get(tx)

  if (!views) {
    const anchor = tx.table('sale_index')
    const idStore = (/tenant_([^."]+)/.exec(anchor)?.[1]) ?? ''

    views = saleHistoryViewsFor(idStore, tx.query.bind(tx), tx.table.bind(tx))
    cache.set(tx, views)
  }

  return views
}

/** Projections for code that quotes tenant tables itself as `"tenant_<id>.<table>"` (SQLite). */
export function saleViewsForTenant (tenant: string): Promise<SaleHistoryViews> {
  const db = connect()
  const port = {
    query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
    table: (name: string) => `"${tenant}.${name}"`
  }

  return saleViewsOf(port as never)
}

/**
 * Projections limited to the sales created in [fromMs, toMs) (not cached: one per range). For reads whose
 * every join is bound to that same sale range: joining two projections over every quarter keeps SQLite
 * from pushing the date filter into each arm, and it reads every line of every quarter.
 */
export function saleViewsForTenantInRange (tenant: string, range: SaleViewRange): Promise<SaleHistoryViews> {
  const db = connect()
  const idStore = (/^tenant_(.+)$/.exec(tenant)?.[1]) ?? ''

  return saleHistoryViewsFor(idStore,
    async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
    name => `"${tenant}.${name}"`, range)
}
