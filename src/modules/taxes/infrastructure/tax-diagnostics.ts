import { QueryTypes, type Sequelize, type Transaction } from 'sequelize'

import { collectionUniqueSpec } from '@modules/cash_management/infrastructure/db/sequelize/migrations/ddl/20261201150000-sale-payment-one-collection-per-method'
import { pCodeRefUniqueSpec } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced'
import { SALE_TAX_LINES_SALE_FK, saleTaxLinesFkHealth } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201171000-sale-tax-lines-fk-restrict'
import { assertSafeSchema, PG_INDEX_VALIDITY_SQL } from '@shared/infrastructure/db/sequelize/migrations/unique-index'
import { STOCK_RECONCILIATION_REPLACEMENTS, stockReconciliationQuery, toStockReconciliationRow } from '@modules/stock/infrastructure/repositories/stock-reconciliation-sql'

/**
 * R10.01 (SPEC §32): diagnóstico fiscal por tenant, SOLO LECTURA.
 * - Postgres: todo corre en una transacción `READ ONLY` que se revierte al final.
 * - SQLite: `PRAGMA query_only = ON` mientras corre (cualquier escritura falla) y solo SELECT.
 * Un chequeo cuyas tablas no existen sale `SKIPPED` (no se consulta: en PG un error abortaría la transacción).
 */
export type DiagnosticStatus = 'OK' | 'WARN' | 'SKIPPED'
export interface DiagnosticCheck { key: string, status: DiagnosticStatus, count: number, detail: unknown }
export interface TaxDiagnosticsReport { schema: string, idStore: string, dialect: string, generatedAt: string, checks: DiagnosticCheck[] }

type Select = <T extends object>(sql: string, replacements?: Record<string, unknown>) => Promise<T[]>

/** Ejecuta `fn` sin poder escribir en la base. */
export async function withReadOnly<T> (db: Sequelize, fn: (select: Select) => Promise<T>): Promise<T> {
  const d = db.getDialect()
  const make = (transaction?: Transaction): Select => async <R extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements, transaction }) as R[]
  if (d === 'postgres') {
    const transaction = await db.transaction()
    try {
      await db.query('SET TRANSACTION READ ONLY', { transaction })
      return await fn(make(transaction))
    } finally {
      await transaction.rollback()
    }
  }
  if (d !== 'sqlite') throw new Error(`TAX_DIAGNOSTICS_UNSUPPORTED_DIALECT: ${d}`)
  await db.query('PRAGMA query_only = ON')
  try {
    return await fn(make())
  } finally {
    await db.query('PRAGMA query_only = OFF')
  }
}

const SAMPLE = 50

export async function runTaxDiagnostics (db: Sequelize, input: {
  schema: string
  idStore: string
  /** D-13: periodo de `unclassifiedSales` (formato almacenado de `createdAt`, [startAt, endAt)); ausente = todo. */
  period?: { startAt: string, endAt: string }
}): Promise<TaxDiagnosticsReport> {
  const { schema, idStore, period } = input
  assertSafeSchema(schema)
  const d = db.getDialect()
  const postgres = d === 'postgres'
  const table = (name: string, owner = schema) => postgres ? `"${owner}"."${name}"` : `"${owner}.${name}"`
  return await withReadOnly(db, async select => {
    const existing = new Set((postgres
      ? await select<{ name: string }>('SELECT schemaname || \'.\' || tablename AS name FROM pg_tables WHERE schemaname IN (:schema, \'public\')', { schema })
      : await select<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'table\'')).map(r => r.name))
    const has = (...names: string[]) => names.every(n => existing.has(n.includes('.') ? n : `${schema}.${n}`))
    const checks: DiagnosticCheck[] = []
    const check = async (key: string, tables: string[], run: () => Promise<{ count: number, detail: unknown, warn?: boolean }>) => {
      if (!has(...tables)) { checks.push({ key, status: 'SKIPPED', count: 0, detail: `tablas faltantes: ${tables.filter(t => !has(t)).join(', ')}` }); return }
      const r = await run()
      checks.push({ key, status: (r.warn ?? r.count > 0) ? 'WARN' : 'OK', count: r.count, detail: r.detail })
    }

    let legal: { personType?: string, taxRegime?: string } | undefined
    await check('taxProfile', ['public.app_configurations'], async () => {
      const rows = await select<{ key: string, value: unknown }>(
        `SELECT "key","value" FROM ${table('app_configurations', 'public')}
          WHERE "scope" = 'STORE' AND "ownerId" = :idStore AND "componentName" = 'StoreSettings'
            AND "key" IN ('taxEnabled','taxDefaultCode','taxActivity','pricesIncludeTax','deliveryTaxable')`, { idStore })
      const settings = Object.fromEntries(rows.map(r => [r.key, typeof r.value === 'string' ? safeJson(r.value) : r.value]))
      if (has('store_legal_profiles')) {
        legal = (await select<{ personType: string, taxRegime: string }>(
          `SELECT "personType","taxRegime" FROM ${table('store_legal_profiles')} WHERE "idStore" = :idStore`, { idStore }))[0]
      }
      return { count: 0, detail: { settings, legal: legal ?? null }, warn: settings.taxEnabled === true && !legal }
    })
    await check('juridicaNoResponsable', ['store_legal_profiles'], async () => {
      const bad = legal?.personType === 'JURIDICA' && legal?.taxRegime === 'NO_RESPONSABLE_IVA'
      return { count: bad ? 1 : 0, detail: bad ? 'Persona JURÍDICA marcada NO_RESPONSABLE_IVA: revisar régimen' : null }
    })
    await check('unclassifiedProducts', ['product_models'], async () => {
      const rows = await select<{ pId: string, pName: string, vat: unknown }>(
        `SELECT "pId","pName","vat" FROM ${table('product_models')}
          WHERE "idStore" = :idStore AND COALESCE("pState",1) <> -1 AND ("taxCode" IS NULL OR "taxCode" = '') ORDER BY "pName","pId"`, { idStore })
      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pId: r.pId, pName: r.pName })) }
    })
    // D-13 (RT-03-04): ventas con líneas NO_GRAVADO por falta de clasificación (taxSource UNCLASSIFIED).
    await check('unclassifiedSales', ['product_models_sold', 'orders_statuses'], async () => {
      const columns = (postgres
        ? await select<{ name: string }>('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = :schema AND table_name = \'product_models_sold\'', { schema })
        : await select<{ name: string }>('SELECT name FROM pragma_table_info(:physical)', { physical: `${schema}.product_models_sold` })).map(r => r.name)
      if (!columns.includes('taxSource')) return { count: 0, detail: 'columna taxSource faltante (migración 20261201166000 pendiente)', warn: true }
      const range = period ? 'AND o."createdAt" >= :startAt AND o."createdAt" < :endAt' : ''
      const rows = await select<{ pCodeRef: string, lines: unknown }>(
        `SELECT o."pCodeRef" AS "pCodeRef", COUNT(*) AS "lines" FROM ${table('product_models_sold')} pms
           JOIN ${table('orders_statuses')} o ON o."pCodeRef" = pms."pCodeRef"
          WHERE o."idStore" = :idStore AND pms."taxSource" = 'UNCLASSIFIED' ${range}
          GROUP BY o."pCodeRef" ORDER BY o."pCodeRef"`, { idStore, ...(period ?? {}) })
      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pCodeRef: r.pCodeRef, lines: Number(r.lines) })) }
    })
    await check('legacyVat', ['product_models'], async () => {
      const rows = await select<{ pId: string, pName: string, vat: unknown }>(
        `SELECT "pId","pName","vat" FROM ${table('product_models')}
          WHERE "idStore" = :idStore AND COALESCE("pState",1) <> -1 AND COALESCE("vat",0) <> 0
            AND ("taxCode" IS NULL OR "taxCode" = '') ORDER BY "pName","pId"`, { idStore })
      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pId: r.pId, pName: r.pName, vat: String(r.vat) })) }
    })
    await check('duplicatePCodeRef', ['orders_statuses'], async () => {
      const rows = await select<{ pCodeRef: string, n: unknown }>(
        `SELECT "pCodeRef", COUNT(*) AS "n" FROM ${table('orders_statuses')} WHERE "pCodeRef" IS NOT NULL
          GROUP BY "pCodeRef" HAVING COUNT(*) > 1 ORDER BY "pCodeRef"`)
      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pCodeRef: r.pCodeRef, n: Number(r.n) })) }
    })
    await check('stockKardexMismatch', ['product_models', 'stock_history'], async () => {
      const rows = (await select<Record<string, unknown>>(stockReconciliationQuery(n => table(n)), { ...STOCK_RECONCILIATION_REPLACEMENTS }))
        .map(toStockReconciliationRow)
      return { count: rows.length, detail: rows.slice(0, SAMPLE) }
    })
    await check('pendingSettlement1345', ['accounting_accounts', 'journal_entry_lines'], async () => {
      const [row] = await select<{ debit: unknown, credit: unknown }>(
        `SELECT CAST(COALESCE(SUM(l."debitMinor"),0) AS TEXT) AS "debit", CAST(COALESCE(SUM(l."creditMinor"),0) AS TEXT) AS "credit"
           FROM ${table('journal_entry_lines')} l JOIN ${table('accounting_accounts')} a ON a."id" = l."accountId"
          WHERE a."code" = '1345' AND l."idStore" = :idStore`, { idStore })
      // Unidades menores (centavos) como texto → BigInt: el driver SQLite devolvería SUM como float (> 2^53 pierde).
      const balanceMinor = BigInt(String(row?.debit ?? 0)) - BigInt(String(row?.credit ?? 0))
      return { count: balanceMinor === BigInt(0) ? 0 : 1, detail: { balanceMinor: balanceMinor.toString() } }
    })
    await check('salesWithoutTaxEngineVersion', ['orders_statuses'], async () => {
      const [row] = await select<{ n: unknown }>(
        `SELECT COUNT(*) AS "n" FROM ${table('orders_statuses')} WHERE "idStore" = :idStore AND "taxEngineVersion" IS NULL`, { idStore })
      const n = Number(row?.n ?? 0)
      // Informativo: las ventas previas al motor no tienen versión (se verifican en modo antiguo).
      return { count: n, detail: null, warn: false }
    })
    await check('duplicateCollections', ['sale_payments'], async () => {
      const rows = await select<{ saleId: string, payId: string, n: unknown }>(
        `SELECT "saleId","payId",COUNT(*) AS "n" FROM ${table('sale_payments')} WHERE "direction"='COLLECTION' AND "status"='CONFIRMED'
          GROUP BY "saleId","payId" HAVING COUNT(*) > 1 ORDER BY "saleId","payId"`)
      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ saleId: r.saleId, payId: r.payId, n: Number(r.n) })) }
    })
    // H1 (lote 5): las migraciones no abortan por duplicados; aquí se ve "UNIQUE faltante + duplicados".
    const validity = postgres
      ? new Map((await select<{ name: string, valid: boolean }>(PG_INDEX_VALIDITY_SQL, { schema })).map(r => [r.name, r.valid]))
      : new Map((await select<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'index\'')).map(r => [r.name, true]))
    const missingUnique: Array<{ index: string, duplicates: number }> = []
    for (const [table, spec, dupKey] of [['orders_statuses', pCodeRefUniqueSpec(db, schema), 'duplicatePCodeRef'], ['sale_payments', collectionUniqueSpec(db, schema), 'duplicateCollections']] as const) {
      if (!has(table)) continue
      const present = validity.get(postgres ? spec.index : spec.sqliteName) === true || (await spec.alreadyEnforced?.(validity) ?? false)
      if (!present) missingUnique.push({ index: spec.index, duplicates: checks.find(c => c.key === dupKey)?.count ?? 0 })
    }
    checks.push({ key: 'missingUniqueIndexes', status: !has('orders_statuses') && !has('sale_payments') ? 'SKIPPED' : missingUnique.length > 0 ? 'WARN' : 'OK', count: missingUnique.length,
      detail: missingUnique.length > 0 ? { indexes: missingUnique, fix: `deduplicar y ejecutar npm run repair:unique-indexes -- --schema ${schema}` } : [] })
    if (postgres) {
      // H2: FKs que quedaron NOT VALID (p. ej. sale_tax_lines_sale_fk con huérfanos legacy).
      const notValid = (await select<{ name: string }>(
        'SELECT c.conname AS "name" FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = :schema AND c.contype = \'f\' AND NOT c.convalidated ORDER BY 1', { schema }))
        .map(r => r.name)
      checks.push({ key: 'notValidForeignKeys', status: notValid.length > 0 ? 'WARN' : 'OK', count: notValid.length, detail: notValid })
      const invalid = (await select<{ name: string, valid: boolean }>(PG_INDEX_VALIDITY_SQL, { schema })).filter(r => !r.valid).map(r => r.name)
      checks.push({ key: 'invalidIndexes', status: invalid.length > 0 ? 'WARN' : 'OK', count: invalid.length, detail: invalid })
    } else {
      // N31: en SQLite la FK sale_tax_lines → orders_statuses no existe; se reporta y se buscan huérfanas.
      const fk = await saleTaxLinesFkHealth(db, schema)
      checks.push({ key: 'notValidForeignKeys', status: fk.status === 'SKIPPED' ? 'SKIPPED' : fk.status === 'VALID' ? 'OK' : 'WARN', count: fk.status === 'VALID' || fk.status === 'SKIPPED' ? 0 : 1,
        detail: fk.status === 'VALID' || fk.status === 'SKIPPED' ? [] : [{ fk: SALE_TAX_LINES_SALE_FK, status: fk.status, orphans: fk.orphans }] })
      checks.push({ key: 'invalidIndexes', status: 'SKIPPED', count: 0, detail: 'solo Postgres (CREATE INDEX CONCURRENTLY)' })
    }
    return { schema, idStore, dialect: d, generatedAt: new Date().toISOString(), checks }
  })
}

const safeJson = (value: string): unknown => {
  try { return JSON.parse(value) } catch { return value }
}
