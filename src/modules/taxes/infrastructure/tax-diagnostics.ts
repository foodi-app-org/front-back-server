import { QueryTypes, type Sequelize, type Transaction } from 'sequelize'
import { collectionUniqueSpec } from '@modules/cash_management/infrastructure/db/sequelize/migrations/ddl/20261201150000-sale-payment-one-collection-per-method'
import { msOf, saleHistoryViewsFor } from '@modules/status_order/infrastructure/persistence/sale-history.views'
import { STOCK_RECONCILIATION_REPLACEMENTS, stockReconciliationQuery, toStockReconciliationRow } from '@modules/stock/infrastructure/repositories/stock-reconciliation-sql'
import { assertSafeSchema, PG_INDEX_VALIDITY_SQL } from '@shared/infrastructure/db/sequelize/migrations/unique-index'

import { taxRateAlerts } from '../domain/tax-catalog'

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
  /** C6: instante de referencia para los avisos de tarifas; ausente = ahora. */
  now?: Date
}): Promise<TaxDiagnosticsReport> {
  const { schema, idStore, period } = input
  // Instante de referencia de los avisos de tarifas (inyectable en pruebas).
  const now = input.now ?? new Date()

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
      if (!has(...tables)) { checks.push({ key, status: 'SKIPPED', count: 0, detail: `tablas faltantes: ${tables.filter(t => !has(t)).join(', ')}` })

 return }
      const r = await run()

      checks.push({ key, status: (r.warn ?? r.count > 0) ? 'WARN' : 'OK', count: r.count, detail: r.detail })
    }
    let legal: { personType?: string, taxRegime?: string, exemptProducer?: unknown } | undefined

    await check('taxProfile', ['public.app_configurations'], async () => {
      const rows = await select<{ key: string, value: unknown }>(
        `SELECT "key","value" FROM ${table('app_configurations', 'public')}
          WHERE "scope" = 'STORE' AND "ownerId" = :idStore AND "componentName" = 'StoreSettings'
            AND "key" IN ('taxEnabled','taxDefaultCode','taxActivity','pricesIncludeTax','deliveryTaxable')`, { idStore })
      const settings = Object.fromEntries(rows.map(r => [r.key, typeof r.value === 'string' ? safeJson(r.value) : r.value]))

      // El perfil legal vive en `public` (una fila por comercio), no en el esquema del comercio.
      if (has('public.store_legal_profiles')) {
        legal = (await select<{ personType: string, taxRegime: string }>(
          `SELECT "personType","taxRegime" FROM ${table('store_legal_profiles', 'public')} WHERE "idStore" = :idStore`, { idStore }))[0]
      }

      return { count: 0, detail: { settings, legal: legal ?? null }, warn: settings.taxEnabled === true && !legal }
    })
    await check('juridicaNoResponsable', ['public.store_legal_profiles'], async () => {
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
    // Ventas (ADR-P10): historial ligero, leído por sus proyecciones con los nombres anteriores.
    const views = has('sale_index', 'partition_registry') && !postgres
      ? await saleHistoryViewsFor(idStore, select as never, name => table(name))
      : null
    const SALES = ['sale_index', 'partition_registry']

    // D-13 (RT-03-04): ventas con líneas NO_GRAVADO por falta de clasificación (taxSource UNCLASSIFIED).
    await check('unclassifiedSales', SALES, async () => {
      if (!views) return { count: 0, detail: 'solo SQLite (historial ligero)', warn: false }
      const range = period ? `AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}` : ''
      const rows = await select<{ pCodeRef: string, lines: unknown }>(
        `SELECT o."pCodeRef" AS "pCodeRef", COUNT(*) AS "lines" FROM ${views.sold} pms
           JOIN ${views.orders} o ON o."pCodeRef" = pms."pCodeRef"
          WHERE pms."taxSource" = 'UNCLASSIFIED' ${range}
          GROUP BY o."pCodeRef" ORDER BY o."pCodeRef"`, { ...(period ?? {}) })

      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pCodeRef: r.pCodeRef, lines: Number(r.lines) })) }
    })
    await check('legacyVat', ['product_models'], async () => {
      const rows = await select<{ pId: string, pName: string, vat: unknown }>(
        `SELECT "pId","pName","vat" FROM ${table('product_models')}
          WHERE "idStore" = :idStore AND COALESCE("pState",1) <> -1 AND COALESCE("vat",0) <> 0
            AND ("taxCode" IS NULL OR "taxCode" = '') ORDER BY "pName","pId"`, { idStore })

      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pId: r.pId, pName: r.pName, vat: String(r.vat) })) }
    })
    // C3: productos clasificados como exentos sin que la tienda haya declarado si es productora (art. 477 ET).
    // Solo el productor es responsable por bienes exentos; un minorista debe venderlos como excluidos.
    await check('exemptWithoutProducerDeclaration', ['product_models', 'public.store_legal_profiles'], async () => {
      // La columna se consulta en el catálogo: un SELECT fallido abortaría la transacción de solo lectura en Postgres.
      const columns = (postgres
        ? await select<{ name: string }>('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = \'public\' AND table_name = \'store_legal_profiles\'')
        : await select<{ name: string }>('SELECT name FROM pragma_table_info(:physical)', { physical: 'public.store_legal_profiles' })).map(r => r.name)

      if (!columns.includes('exemptProducer')) return { count: 0, detail: 'columna exemptProducer faltante (migración 20261205110000 pendiente)', warn: true }
      const declared = (await select<{ exemptProducer: unknown }>(
        `SELECT "exemptProducer" FROM ${table('store_legal_profiles', 'public')} WHERE "idStore" = :idStore`, { idStore }))[0]?.exemptProducer

      if (declared != null) return { count: 0, detail: null }
      const rows = await select<{ pId: string, pName: string }>(
        `SELECT "pId","pName" FROM ${table('product_models')}
          WHERE "idStore" = :idStore AND COALESCE("pState",1) <> -1 AND "taxCode" = 'IVA_EXENTO' ORDER BY "pName","pId"`, { idStore })

      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pId: r.pId, pName: r.pName })) }
    })
    // 2.1: productos y complementos marcados con otro comercio y los que no tienen comercio asignado (se tratan
    // como propios; conviene asignarlo). La venta ACEPTA los de otro comercio y marca la línea vendida con el
    // comercio de la venta; lo que no funciona para ellos es el reintegro a inventario en una devolución.
    await check('foreignCatalogItems', ['product_models'], async () => {
      const count = async (name: string, where: string) => Number((await select<{ n: unknown }>(
        `SELECT COUNT(*) AS "n" FROM ${table(name)} WHERE ${where}`, { idStore }))[0]?.n ?? 0)
      const foreign = '"idStore" IS NOT NULL AND TRIM("idStore") <> \'\' AND "idStore" <> :idStore'
      const unassigned = '("idStore" IS NULL OR TRIM("idStore") = \'\')'
      const withExtras = has('products_extras')
      const detail = {
        foreignProducts: await count('product_models', foreign),
        unassignedProducts: await count('product_models', unassigned),
        foreignExtras: withExtras ? await count('products_extras', foreign) : null,
        unassignedExtras: withExtras ? await count('products_extras', unassigned) : null
      }
      const notRestockable = detail.foreignProducts + (detail.foreignExtras ?? 0)

      return { count: notRestockable, detail, warn: notRestockable > 0 || detail.unassignedProducts > 0 || (detail.unassignedExtras ?? 0) > 0 }
    })
    // C6 (R4.10): categorías cuya tarifa venció, vence pronto o tiene la certificación anual por renovar,
    // con los productos del comercio que las usan.
    await check('taxRateAlerts', ['product_models'], async () => {
      const alerts = taxRateAlerts(now)

      if (alerts.length === 0) return { count: 0, detail: [] }
      const rows = await select<{ taxCode: string, n: unknown }>(
        `SELECT "taxCode", COUNT(*) AS "n" FROM ${table('product_models')}
          WHERE "idStore" = :idStore AND COALESCE("pState",1) <> -1 AND "taxCode" IN (:codes) GROUP BY "taxCode"`,
        { idStore, codes: alerts.map(alert => alert.code) })
      const used = new Map(rows.map(row => [row.taxCode, Number(row.n)]))
      const detail = alerts.map(alert => ({ code: alert.code, kind: alert.kind, until: alert.until, products: used.get(alert.code) ?? 0 }))

      return { count: detail.reduce((sum, row) => sum + row.products, 0), detail, warn: detail.some(row => row.products > 0) }
    })
    // sale_index tiene pCodeRef UNIQUE por construcción; se conserva la comprobación como defensa.
    await check('duplicatePCodeRef', ['sale_index'], async () => {
      const rows = await select<{ pCodeRef: string, n: unknown }>(
        `SELECT "pCodeRef", COUNT(*) AS "n" FROM ${table('sale_index')} WHERE "pCodeRef" IS NOT NULL
          GROUP BY "pCodeRef" HAVING COUNT(*) > 1 ORDER BY "pCodeRef"`)

      return { count: rows.length, detail: rows.slice(0, SAMPLE).map(r => ({ pCodeRef: r.pCodeRef, n: Number(r.n) })) }
    })
    await check('stockKardexMismatch', ['product_models', 'stock_history'], async () => {
      const rows = (await select<Record<string, unknown>>(stockReconciliationQuery(n => table(n)), { ...STOCK_RECONCILIATION_REPLACEMENTS }))
        .map(toStockReconciliationRow)

      return { count: rows.length, detail: rows.slice(0, SAMPLE) }
    })
    // C10: la cuenta se identifica por su clave de sistema (el código cambia según la semilla: 1345 o 138095).
    await check('pendingSettlement1345', ['accounting_accounts', 'journal_entry_lines'], async () => {
      const [row] = await select<{ debit: unknown, credit: unknown }>(
        `SELECT CAST(COALESCE(SUM(l."debitMinor"),0) AS TEXT) AS "debit", CAST(COALESCE(SUM(l."creditMinor"),0) AS TEXT) AS "credit"
           FROM ${table('journal_entry_lines')} l JOIN ${table('accounting_accounts')} a ON a."id" = l."accountId"
          WHERE a."systemKey" = 'PENDING_SETTLEMENT' AND l."idStore" = :idStore`, { idStore })
      // Unidades menores (centavos) como texto → BigInt: el driver SQLite devolvería SUM como float (> 2^53 pierde).
      const balanceMinor = BigInt(String(row?.debit ?? 0)) - BigInt(String(row?.credit ?? 0))

      return { count: balanceMinor === BigInt(0) ? 0 : 1, detail: { balanceMinor: balanceMinor.toString() } }
    })
    await check('salesWithoutTaxEngineVersion', SALES, async () => {
      if (!views) return { count: 0, detail: 'solo SQLite (historial ligero)', warn: false }
      const [row] = await select<{ n: unknown }>(`SELECT COUNT(*) AS "n" FROM ${views.orders} o WHERE "taxEngineVersion" IS NULL`)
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

    for (const [table, spec, dupKey] of [['sale_payments', collectionUniqueSpec(db, schema), 'duplicateCollections']] as const) {
      if (!has(table)) continue
      const present = validity.get(postgres ? spec.index : spec.sqliteName) === true || (await spec.alreadyEnforced?.(validity) ?? false)

      if (!present) missingUnique.push({ index: spec.index, duplicates: checks.find(c => c.key === dupKey)?.count ?? 0 })
    }
    checks.push({ key: 'missingUniqueIndexes', status: !has('sale_payments') ? 'SKIPPED' : missingUnique.length > 0 ? 'WARN' : 'OK', count: missingUnique.length,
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
      // ADR-P10: el desglose fiscal referencia su venta con FK dentro de cada partición; se verifica con foreign_key_check.
      const physical = has('partition_registry')
        ? (await select<{ physicalName: string }>(`SELECT "physicalName" FROM ${table('partition_registry')} WHERE "partitionGroup" = 'sale_history'`)).map(r => `${schema}.${r.physicalName}`)
        : []
      const broken: Array<{ table: string, parent: string, rowid: unknown }> = []

      for (const name of physical) {
        if (!existing.has(name)) continue
        for (const r of await select<{ table: string, parent: string, rowid: unknown }>('SELECT "table","parent","rowid" FROM pragma_foreign_key_check(:name)', { name })) broken.push(r)
      }
      checks.push({ key: 'notValidForeignKeys', status: physical.length === 0 ? 'SKIPPED' : broken.length > 0 ? 'WARN' : 'OK', count: broken.length, detail: broken.slice(0, SAMPLE) })
      checks.push({ key: 'invalidIndexes', status: 'SKIPPED', count: 0, detail: 'solo Postgres (CREATE INDEX CONCURRENTLY)' })
    }

    return { schema, idStore, dialect: d, generatedAt: new Date().toISOString(), checks }
  })
}

const safeJson = (value: string): unknown => {
  try { return JSON.parse(value) } catch { return value }
}
