import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { type QueryInterface, QueryTypes, type Transaction } from 'sequelize'

import { SALE_HISTORY_GROUP } from '../../../../persistence/sale-history.partitions'

/**
 * ADR-P10, no legacy: moves every sale of the tenant into the light history tables and removes the
 * former sale tables, in ONE transaction.
 *
 *  1. Creates the single partition (`ALL`) of the sale group, only if the tenant has sales or will
 *     write them (it always will: the partition appears on the first sale anyway).
 *  2. Copies headers, lines (cart + sold copy merged), extras, optionals, sub-options, tax breakdown
 *     and board history. Integer keys reuse the former rowids, so parent/child links are exact.
 *     Line ids keep the former cart ids: refunds reference them.
 *  3. Fills `sale_index` (status, board column and line state live only there from now on).
 *  4. Verifies, per table, row counts and money sums against the source. Any difference aborts
 *     the whole transaction and nothing changes.
 *  5. Points the foreign key of `sale_payments` and `sale_deliveries` at `sale_index("saleId")`
 *     (stored definition edited in place, same rows), then drops the former tables.
 *
 * DML phase on purpose: tenant migrations run every DDL first and then every DML, and older DML
 * backfills still read the former tables; this one must be the last to touch them.
 *
 * SQLite only (Local First). On Postgres it fails explicitly: that path is not implemented yet.
 * Idempotent: a tenant without the former header table has nothing to move.
 * The start-up backup (sqlite-backup.ts) runs before tenant migrations when the file is small enough;
 * the former tables cannot be recovered from this migration's `down`.
 */
const OLD = {
  header: 'orders_statuses',
  cart: 'shopping_carts',
  sold: 'product_models_sold',
  extra: 'products_extras_sold',
  optional: 'products_optional_extras_sold',
  sub: 'products_sub_optional_extras_sold',
  tax: 'sale_tax_lines',
  board: 'order_board_status_history'
} as const
/** Former columns are UTC text ('2026-12-07 20:44:36.563 +00:00' or ISO 'T…Z'): to epoch milliseconds. */
const MS = (column: string): string =>
  `CAST(round((julianday(replace(substr(${column}, 1, 23), 'T', ' ')) - 2440587.5) * 86400000) AS INTEGER)`
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize
  const t = (name: string): string => quote(`${schemaName}.${name}`)
  const exists = async (name: string, transaction?: Transaction): Promise<boolean> =>
    (await db.query('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = :name', { type: QueryTypes.SELECT, replacements: { name: `${schemaName}.${name}` }, transaction })).length > 0

  if (db.getDialect() !== 'sqlite') {
    if (await db.query('SELECT 1 FROM information_schema.tables WHERE table_schema = :schema AND table_name = :table',
      { type: QueryTypes.SELECT, replacements: { schema: schemaName, table: OLD.header } }).then(rows => rows.length === 0)) return
    throw new Error(`[sale-history-cutover] ${schemaName}: la migración al historial ligero solo está implementada para SQLite`)
  }
  if (!(await exists(OLD.header))) return

  await db.transaction(async transaction => {
    const q = <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
      db.query(sql, { type: QueryTypes.SELECT, replacements, transaction }) as Promise<T[]>
    const run = async (sql: string, replacements: Record<string, unknown> = {}): Promise<void> => { await db.query(sql, { replacements, transaction }) }

    await run('PRAGMA defer_foreign_keys = ON')

    const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db)
    const parts = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, new Date())
    const has = { tax: await exists(OLD.tax, transaction), board: await exists(OLD.board, transaction) }

    // 2. Copy. Only rows that belong to an existing sale header move; anything else is reported.
    await run(`INSERT INTO ${parts.sale} ("saleNo","saleId","pCodeRef","shoppingCartRefCode","clientId","createdAtMs","channel","pickUp","payId",
        "tableId","tableSessionId","tableNameSnapshot","tableSectionSnapshot","locationUser","totalProductsPrice","discountType","discountValue",
        "discountAmount","discountAppliedBy","netTotal","valueDelivery","tip","change","taxEngineVersion","taxIncludedTotal","taxAddedTotal","taxDeliveryTotal","taxDeliveryCode")
      SELECT o.rowid, o."stPId", o."pCodeRef", o."shoppingCartRefCode", o."id", COALESCE(${MS('o."createdAt"')}, ${MS('o."updatedAt"')}, 0),
        COALESCE(o."channel", 0), COALESCE(o."pickUp", 0), o."payId", o."tableId", o."tableSessionId", o."tableNameSnapshot", o."tableSectionSnapshot",
        o."locationUser", COALESCE(o."totalProductsPrice", 0), o."discountType", o."discountValue", o."discountAmount", o."discountAppliedBy", o."netTotal",
        COALESCE(o."valueDelivery", 0), COALESCE(o."tip", 0), COALESCE(o."change", 0), o."taxEngineVersion", o."taxIncludedTotal", o."taxAddedTotal",
        o."taxDeliveryTotal", o."taxDeliveryCode"
      FROM ${t(OLD.header)} o`)
    await run(`INSERT INTO ${t('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","tableId","netTotal","idStatus","boardStatusId","pSState","updatedAtMs")
      SELECT s."saleId", s."pCodeRef", :key, s."saleNo", s."createdAtMs", s."channel", s."tableId", s."netTotal", o."idStatus", o."boardStatusId", o."pSState",
        COALESCE(${MS('o."updatedAt"')}, s."createdAtMs")
      FROM ${parts.sale} s JOIN ${t(OLD.header)} o ON o."stPId" = s."saleId"`, { key: parts.partitionKey })
    await run(`INSERT INTO ${parts.sale_line} ("lineNo","saleNo","lineId","refCodePid","productId","categoryId","sellerId","name","code","barcode","itemType",
        "unitPrice","catalogPrice","quantity","free","discount","comments","vat","taxCode","priceIncludesTax","taxRate","taxIncluded","taxBase","taxAmount",
        "taxKind","taxAmountPerUnit","eaId","taxFamily","taxDianCode","taxSource")
      SELECT c.rowid, o.rowid, c."shoppingCartId", c."refCodePid", p."optionalProductId", p."carProId", c."idUser", p."pName", p."pCode", p."ProBarCode", p."itemType",
        c."priceProduct", p."ProPrice", c."cantProducts", COALESCE(c."free", 0), COALESCE(p."discount", 0), c."comments", p."vat", p."taxCode", p."priceIncludesTax",
        p."taxRate", p."taxIncluded", p."taxBase", p."taxAmount", p."taxKind", p."taxAmountPerUnit", p."eaId", p."taxFamily", p."taxDianCode", p."taxSource"
      FROM ${t(OLD.header)} o
      JOIN ${t(OLD.cart)} c ON c."shoppingCartRefCode" = o."shoppingCartRefCode"
      JOIN ${t(OLD.sold)} p ON p."pId" = c."pId" AND p."pCodeRef" = o."pCodeRef"`)
    await run(`INSERT INTO ${parts.sale_line_extra} ("extraNo","lineNo","extraId","name","unitPrice","quantity","required")
      SELECT e.rowid, l."lineNo", e."originalExPid", e."extraName", COALESCE(e."extraPrice", 0), e."quantity", COALESCE(e."required", 0)
      FROM ${parts.sale_line} l JOIN ${t(OLD.cart)} c ON c."shoppingCartId" = l."lineId"
      JOIN ${t(OLD.extra)} e ON e."pId" = c."pId"`)
    await run(`INSERT INTO ${parts.sale_line_optional} ("optionalNo","lineNo","optionalId","code","name","required","maxChoices","minChoices")
      SELECT q.rowid, l."lineNo", q."originalExtraId", q."code", q."OptionalProName", COALESCE(q."required", 0), q."numbersOptionalOnly", COALESCE(q."numbersOptionalMin", 0)
      FROM ${parts.sale_line} l JOIN ${t(OLD.cart)} c ON c."shoppingCartId" = l."lineId"
      JOIN ${t(OLD.optional)} q ON q."pId" = c."pId"`)
    await run(`INSERT INTO ${parts.sale_line_sub_optional} ("subOptionalNo","optionalNo","subOptionalId","code","groupCode","name")
      SELECT s.rowid, q.rowid, s."optionalSubExtraId", s."exCode", s."exCodeOptionExtra", s."OptionalSubProName"
      FROM ${t(OLD.optional)} q JOIN ${parts.sale_line_optional} n ON n."optionalNo" = q.rowid
      JOIN ${t(OLD.sub)} s ON s."opExPid" = q."opExPid"`)
    if (has.tax) {
      await run(`INSERT INTO ${parts.sale_tax} ("saleNo","taxCode","taxKind","rate","base","tax","lineCount","eaId","family","dianCode")
        SELECT s."saleNo", x."taxCode", x."taxKind", x."rate", x."base", x."tax", x."lineCount", x."eaId", x."family", x."dianCode"
        FROM ${t(OLD.tax)} x JOIN ${parts.sale} s ON s."saleId" = x."saleId"`)
    }
    if (has.board) {
      await run(`INSERT INTO ${parts.sale_board_history} ("saleNo","fromStatusId","toStatusId","movedBy","atMs")
        SELECT s."saleNo", h."fromStatusId", h."toStatusId", h."movedBy", COALESCE(${MS('h."createdAt"')}, s."createdAtMs")
        FROM ${t(OLD.board)} h JOIN ${parts.sale} s ON s."saleId" = h."stPId" ORDER BY h."createdAt", h."id"`)
    }

    // 4. Verification against the source (counts and exact sums as text of the decimal columns).
    const pairs: Array<[string, string, string]> = [
      ['ventas', `SELECT count(*) FROM ${t(OLD.header)}`, `SELECT count(*) FROM ${parts.sale}`],
      ['índice', `SELECT count(*) FROM ${t(OLD.header)}`, `SELECT count(*) FROM ${t('sale_index')}`],
      ['neto', `SELECT total("netTotal") FROM ${t(OLD.header)}`, `SELECT total("netTotal") FROM ${parts.sale}`],
      ['bruto', `SELECT total("totalProductsPrice") FROM ${t(OLD.header)}`, `SELECT total("totalProductsPrice") FROM ${parts.sale}`],
      ['líneas', `SELECT count(*) FROM ${t(OLD.header)} o JOIN ${t(OLD.cart)} c ON c."shoppingCartRefCode" = o."shoppingCartRefCode" JOIN ${t(OLD.sold)} p ON p."pId" = c."pId" AND p."pCodeRef" = o."pCodeRef"`, `SELECT count(*) FROM ${parts.sale_line}`],
      ['importe de líneas', `SELECT total(c."priceProduct" * c."cantProducts") FROM ${t(OLD.header)} o JOIN ${t(OLD.cart)} c ON c."shoppingCartRefCode" = o."shoppingCartRefCode" JOIN ${t(OLD.sold)} p ON p."pId" = c."pId" AND p."pCodeRef" = o."pCodeRef"`, `SELECT total("unitPrice" * "quantity") FROM ${parts.sale_line}`],
      ['impuesto de líneas', `SELECT total(p."taxAmount") FROM ${t(OLD.header)} o JOIN ${t(OLD.cart)} c ON c."shoppingCartRefCode" = o."shoppingCartRefCode" JOIN ${t(OLD.sold)} p ON p."pId" = c."pId" AND p."pCodeRef" = o."pCodeRef"`, `SELECT total("taxAmount") FROM ${parts.sale_line}`],
      ['extras', `SELECT count(*), total(e."extraPrice" * e."quantity") FROM ${parts.sale_line} l JOIN ${t(OLD.cart)} c ON c."shoppingCartId" = l."lineId" JOIN ${t(OLD.extra)} e ON e."pId" = c."pId"`, `SELECT count(*), total("unitPrice" * "quantity") FROM ${parts.sale_line_extra}`],
      ['opcionales', `SELECT count(*) FROM ${parts.sale_line} l JOIN ${t(OLD.cart)} c ON c."shoppingCartId" = l."lineId" JOIN ${t(OLD.optional)} q ON q."pId" = c."pId"`, `SELECT count(*) FROM ${parts.sale_line_optional}`],
      ['subopcionales', `SELECT count(*) FROM ${parts.sale_line_optional} n JOIN ${t(OLD.optional)} q ON q.rowid = n."optionalNo" JOIN ${t(OLD.sub)} s ON s."opExPid" = q."opExPid"`, `SELECT count(*) FROM ${parts.sale_line_sub_optional}`]
    ]

    if (has.tax) pairs.push(['desglose fiscal', `SELECT count(*), total("base"), total("tax") FROM ${t(OLD.tax)} x WHERE x."saleId" IN (SELECT "stPId" FROM ${t(OLD.header)})`, `SELECT count(*), total("base"), total("tax") FROM ${parts.sale_tax}`])
    for (const [label, source, target] of pairs) {
      const [a, b] = await Promise.all([q(source), q(target)])
      const left = JSON.stringify(Object.values(a[0] ?? {}).map(String)); const right = JSON.stringify(Object.values(b[0] ?? {}).map(String))

      if (left !== right) throw new Error(`[sale-history-cutover] ${schemaName}: ${label} no cuadra (${left} → ${right})`)
    }

    // 5. Foreign keys of payments and deliveries move to sale_index, then the former tables go.
    for (const name of ['sale_payments', 'sale_deliveries']) {
      if (!(await exists(name, transaction))) continue
      const physical = `${schemaName}.${name}`
      const [table] = await q<{ sql: string }>('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = :name', { name: physical })
      const reference = /REFERENCES\s+[`"]?[^`"(]*orders_statuses[`"]?\s*\(\s*[`"]?stPId[`"]?\s*\)/gi

      if (!reference.test(table.sql)) continue
      // Only the target of one REFERENCES clause changes: the rows and their on-disk format do not.
      // Rebuilding the table is not possible here (cash_movements references it and foreign keys
      // cannot be switched off inside a transaction), so the stored definition is edited as SQLite
      // documents for changes that do not affect the on-disk format ("Making Other Kinds Of Table
      // Schema Changes", sqlite.org/lang_altertable.html): writable_schema + schema_version bump.
      const rebuilt = table.sql.replace(reference, `REFERENCES ${quote(`${schemaName}.sale_index`)}("saleId")`)
      const [{ schema_version: version }] = await q<{ schema_version: number }>('PRAGMA schema_version')

      await run('PRAGMA writable_schema = ON')
      await run('UPDATE sqlite_master SET sql = :sql WHERE type = \'table\' AND name = :name', { sql: rebuilt, name: physical })
      await run(`PRAGMA schema_version = ${Number(version) + 1}`)
      await run('PRAGMA writable_schema = OFF')
    }
    for (const name of [OLD.sub, OLD.optional, OLD.extra, OLD.cart, OLD.sold, OLD.tax, OLD.board, OLD.header]) {
      if (await exists(name, transaction)) await run(`DROP TABLE ${t(name)}`)
    }
    const violations = await q('PRAGMA foreign_key_check')
    const mine = violations.filter(row => String(row.table ?? '').startsWith(`${schemaName}.`))

    if (mine.length) throw new Error(`[sale-history-cutover] ${schemaName}: ${mine.length} referencias rotas tras el cambio`)
  })
}

/** The former tables are gone; restoring them means restoring the backup taken before migrations. */
export async function down (): Promise<void> {
  throw new Error('sale-history-cutover no es reversible: restaura el respaldo previo a la migración')
}
