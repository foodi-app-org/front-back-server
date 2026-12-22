/* eslint-disable no-console */
/**
 * «Unidades vendidas» (getTotalProductsSold) y columna «Vendidas» del listado de productos
 * (getListMetrics → soldUnits) con historial de ventas repartido en varios trimestres
 * (particiones físicas reales del grupo sale_history, creadas por el enrutador de producción),
 * devoluciones completadas y el rollup de ventas reconstruido como en la aplicación.
 * Base desechable (tenant-sandbox + isolate.js): no toca ninguna base del POS.
 *
 * Mide p50/p95/p99 y sentencias SQL por llamada; verifica las unidades netas contra un cálculo
 * directo sobre las líneas (concluidas − devueltas).
 *
 * Uso: POS_BENCH_ROOT=<dir> TS_NODE_TRANSPILE_ONLY=true node -r ts-node/register -r tsconfig-paths/register \
 *        scripts/bench/product-sold-units.ts --sales 1000000 --products 100000 [--quarters 8] [--refund-rate 0.03] [--label antes]
 */
import os from 'node:os'

import { createTenantSandbox } from '../../src/modules/cash_management/__tests__/support/tenant-sandbox'

// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./isolate').isolate({})
process.env.REGION = process.env.REGION ?? '0c0c0c0c-0000-4000-8000-000000000057'
process.env.DEFAULT_CATEGORY = process.env.DEFAULT_CATEGORY ?? 'General'

const num = (name: string, fallback: number): number => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : fallback }
const str = (name: string, fallback: string): string => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? String(process.argv[i + 1]) : fallback }
const SALES = num('sales', 100000)
const PRODUCTS = num('products', 20000)
const QUARTERS = num('quarters', 8)
const REFUND_RATE = num('refund-rate', 0.03)
const RUNS = num('runs', 30)
const LABEL = str('label', 'actual')
const STORE = 'b3e1c2d4-5f60-4a7b-8c9d-0e1f2a3b4c5d'
const OWNER = 'c4f2d3e5-6071-4b8c-9dae-1f203b4c5d6e'

let seed = 7
const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const uuid = (prefix: string, i: number): string => `${prefix}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const sandbox = createTenantSandbox(STORE, { id: OWNER })
const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]
const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d
let statements = 0
const report = (row: Record<string, unknown>): void => console.log(JSON.stringify({ label: LABEL, sales: SALES, products: PRODUCTS, quarters: QUARTERS, ...row }))

async function measure (scenario: string, fn: () => Promise<unknown>): Promise<void> {
  statements = 0
  const s0 = process.hrtime.bigint()
  await fn()
  const firstMs = Number(process.hrtime.bigint() - s0) / 1e6
  const perCall = statements
  const times: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const s = process.hrtime.bigint()
    await fn()
    times.push(Number(process.hrtime.bigint() - s) / 1e6)
  }
  times.sort((a, b) => a - b)
  report({ scenario, firstMs: round(firstMs), p50: round(percentile(times, 0.5)), p95: round(percentile(times, 0.95)), p99: round(percentile(times, 0.99)), sqlPerCall: perCall })
}

async function main (): Promise<void> {
  await sandbox.setup()
  const db = sandbox.db.connect()
  const tenant = sandbox.db.tenant
  const T = (name: string): string => `"${tenant}.${name}"`
  ;(db as any).options.logging = () => { statements += 1 }
  const raw = await (db as any).connectionManager.getConnection({})
  const all = (sql: string, params: Record<string, unknown> = {}): Promise<any[]> => new Promise((resolve, reject) =>
    raw.all(sql, Object.fromEntries(Object.entries(params).map(([k, v]) => [`:${k}`, v])), (e: Error | null, rows: any[]) => (e ? reject(e) : resolve(rows))))
  const run = (sql: string, params: Record<string, unknown> = {}): Promise<void> => new Promise((resolve, reject) =>
    raw.run(sql, Object.fromEntries(Object.entries(params).map(([k, v]) => [`:${k}`, v])), (e: Error | null) => (e ? reject(e) : resolve())))
  const port = { dialect: 'sqlite', query: all, exec: run, table: T }

  // Inserción genérica: columnas NOT NULL sin default se rellenan según su tipo.
  const inserter = async (table: string, given: string[]) => {
    const info = await all(`PRAGMA table_info(${table})`)
    const fill = info.filter((c: any) => c.notnull && c.dflt_value === null && !given.includes(c.name) && !(c.pk && /INT/i.test(c.type)))
    const value = (type: string): unknown => /INT|BOOL|DEC|REAL|NUM|FLOAT|DOUBLE/i.test(type) ? 0 : /DATE|TIME/i.test(type) ? new Date().toISOString() : 'x'
    const cols = [...given, ...fill.map((c: any) => c.name)]
    const statement = raw.prepare(`INSERT INTO ${table} (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    const defaults = fill.map((c: any) => value(c.type))
    return {
      add: (values: unknown[]) => statement.run([...values, ...defaults]),
      done: () => new Promise(resolve => statement.finalize(resolve))
    }
  }

  const statuses = await all(`SELECT "idStatus", "state" FROM ${T('order_status_types')}`)
  const concluded = statuses.filter(s => Number(s.state) === 4).map(s => String(s.idStatus))
  const others = statuses.filter(s => Number(s.state) !== 4).map(s => String(s.idStatus))
  if (!concluded.length) throw new Error('sin estado concluido en order_status_types')

  const { partitionRouter, partitionRegistry } = require('../../src/modules/partitioning/main/partition-catalog')
  const { SALE_HISTORY_GROUP } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.partitions')
  const t0 = Date.now()
  await run('BEGIN')
  const product = await inserter(T('product_models'), ['pId', 'idStore', 'id', 'pName', 'pCode', 'ProPrice', 'pState', 'stock', 'manageStock', 'createdAt', 'updatedAt'])
  for (let i = 1; i <= PRODUCTS; i++) {
    const stamp = new Date(Date.UTC(2024, 0, 1) + i * 1000).toISOString()
    product.add([uuid('00000000', i), STORE, OWNER, `Producto ${i}`, `SKU-${i}`, 1000, 1, 10, 1, stamp, stamp])
  }
  await product.done()
  await run('COMMIT')

  const expected = new Map<string, number>()
  const refunds: Array<{ saleId: string, lineId: string, quantity: number }> = []
  let saleNo = 0
  const policy = await partitionRegistry.policy(port, SALE_HISTORY_GROUP)
  if (policy.granularity !== 'QUARTER') await partitionRegistry.activate(port, SALE_HISTORY_GROUP, 'QUARTER', new Date(Date.UTC(2025, 0, 1)))
  // Trimestres completos a partir de la activación (las migraciones la fijan al instalar): antes de ella todo va a ALL.
  const activeFrom = (await partitionRegistry.policy(port, SALE_HISTORY_GROUP)).activeFrom ?? new Date(Date.UTC(2025, 0, 1))
  const baseYear = activeFrom.getUTCFullYear()
  const baseQuarter = Math.floor(activeFrom.getUTCMonth() / 3) + 1
  for (let q = 0; q < QUARTERS; q++) {
    // Trimestres de Bogotá (UTC−5): [inicio UTC + 6 h, fin UTC) cae entero dentro de la partición.
    const start = new Date(Date.UTC(baseYear, (baseQuarter + q) * 3, 1) + 6 * 3600_000)
    const end = new Date(Date.UTC(baseYear, (baseQuarter + q) * 3 + 3, 1))
    const tables = await partitionRouter.forWrite(port, SALE_HISTORY_GROUP, start)
    const key = String(tables.partitionKey ?? tables.key ?? '')
    const keyRows = key ? [] : await all(`SELECT "partitionKey" FROM ${T('partition_registry')} WHERE "physicalName" = :name`, { name: String(tables.sale).replace(/"/g, '').split('.').pop() })
    const partitionKey = key || String(keyRows[0]?.partitionKey ?? '')
    await run('BEGIN')
    const sale = await inserter(String(tables.sale), ['saleNo', 'saleId', 'pCodeRef', 'shoppingCartRefCode', 'createdAtMs', 'channel', 'totalProductsPrice', 'netTotal'])
    const index = await inserter(T('sale_index'), ['saleId', 'pCodeRef', 'partitionKey', 'saleNo', 'createdAtMs', 'channel', 'netTotal', 'idStatus', 'pSState', 'updatedAtMs'])
    const line = await inserter(String(tables.sale_line), ['lineNo', 'saleNo', 'lineId', 'refCodePid', 'productId', 'categoryId', 'name', 'code', 'itemType', 'unitPrice', 'catalogPrice', 'quantity'])
    const perQuarter = Math.floor(SALES / QUARTERS)
    for (let k = 0; k < perQuarter; k++) {
      saleNo += 1
      const ms = start.getTime() + Math.floor((k / perQuarter) * (end.getTime() - start.getTime()))
      const saleId = uuid('0000005a', saleNo)
      const isConcluded = random() < 0.85
      const status = isConcluded ? concluded[0] : others[saleNo % Math.max(1, others.length)] ?? concluded[0]
      sale.add([saleNo, saleId, `T-${saleNo}`, `REF-${saleNo}`, ms, 1, 1000, 1000])
      index.add([saleId, `T-${saleNo}`, partitionKey, saleNo, ms, 1, 1000, status, '1', ms])
      const lines = 1 + Math.floor(random() * 4)
      for (let j = 0; j < lines; j++) {
        // Productos recientes (página 1 del listado) más vendidos: sesgo hacia ids altos.
        const p = PRODUCTS - Math.floor(Math.pow(random(), 3) * PRODUCTS)
        const productId = uuid('00000000', Math.max(1, p))
        const quantity = 1 + Math.floor(random() * 3)
        const lineId = uuid('0000001e', saleNo * 8 + j)
        line.add([saleNo * 8 + j, saleNo, lineId, `RC-${saleNo}-${j}`, productId, 'cat', 'x', 'GEN', 'PRODUCT', 1000, 1000, quantity])
        if (isConcluded) expected.set(productId, (expected.get(productId) ?? 0) + quantity)
        if (isConcluded && random() < REFUND_RATE) refunds.push({ saleId, lineId, quantity: 1 })
      }
    }
    await sale.done(); await index.done(); await line.done()
    await run('COMMIT')
    console.log(`  trimestre ${partitionKey}: ${perQuarter} ventas (${Math.round((Date.now() - t0) / 1000)} s)`)
  }
  // Devoluciones completadas (1 unidad de la línea).
  await run('BEGIN')
  const refund = await inserter(T('sale_refunds'), ['id', 'saleId', 'status', 'idempotencyKey'])
  const item = await inserter(T('sale_refund_items'), ['id', 'refundId', 'shoppingCartId', 'quantity'])
  refunds.forEach((r, i) => {
    refund.add([uuid('000000de', i + 1), r.saleId, 'COMPLETED', `bench-${i + 1}`])
    item.add([uuid('000000df', i + 1), uuid('000000de', i + 1), r.lineId, r.quantity])
  })
  await refund.done(); await item.done()
  await run('COMMIT')

  const rollup = require('../../src/modules/sales/infrastructure/persistence/sale-rollup')
  await rollup.installSaleRollup(port)
  await rollup.markAllSlotsDirty(port)
  for (let step = await rollup.refreshSaleRollup(port, num('refresh-step', 50000)); step > 0; step = await rollup.refreshSaleRollup(port, num('refresh-step', 50000))) { /* reconstrucción */ }
  if (process.argv.includes('--diag-slots')) {
    const SLOT = 15 * 60 * 1000
    const stored = new Map((await all(`SELECT "slot", SUM("units") AS u FROM ${T('sale_rollup_slot')} GROUP BY "slot"`)).map((r: any) => [Number(r.slot), Number(r.u)]))
    const lines = await all(`SELECT "physicalName" FROM ${T('partition_registry')} WHERE "logicalTable" = 'sale_line'`)
    const live = new Map<number, number>()
    for (const part of lines) {
      const name = String(part.physicalName).startsWith(tenant) ? `"${part.physicalName}"` : T(part.physicalName)
      for (const r of await all(`SELECT i."createdAtMs" / ${SLOT} AS slot, SUM(l."quantity") AS u FROM ${T('sale_index')} i JOIN ${name} l ON l."saleNo" = i."saleNo" GROUP BY 1`)) {
        live.set(Number(r.slot), (live.get(Number(r.slot)) ?? 0) + Number(r.u))
      }
    }
    const slots = [...new Set([...stored.keys(), ...live.keys()])].sort((a, b) => a - b)
    const bad = slots.filter(slot => (stored.get(slot) ?? 0) !== (live.get(slot) ?? 0))
    const order = new Map(slots.map((slot, i) => [slot, i]))
    console.log(JSON.stringify({ scenario: 'diag-slots', slots: slots.length, bad: bad.length, firstBad: bad.slice(0, 5).map(slot => ({ slot, idx: order.get(slot), stored: stored.get(slot) ?? 0, live: live.get(slot) ?? 0 })), lastBad: bad.slice(-3).map(slot => ({ slot, idx: order.get(slot) })) }))
  }
  await run('ANALYZE')
  await run('PRAGMA wal_checkpoint(TRUNCATE)')
  await (db as any).connectionManager.releaseConnection(raw)
  report({ scenario: 'carga', ms: Date.now() - t0, refunds: refunds.length })

  const { SequelizeProductRepository } = require('../../src/modules/products/infrastructure/repositories/sequelize.controller.repository')
  const { SequelizeStockRepository } = require('../../src/modules/stock/infrastructure/repositories/sequelize.controller.repository')
  const repo = new SequelizeProductRepository(tenant)
  const stock = new SequelizeStockRepository(tenant)
  const page = Array.from({ length: 20 }, (_, i) => uuid('00000000', PRODUCTS - i))
  if (process.argv.includes('--explain')) {
    for (const t of ['sale_refunds', 'sale_refund_items', 'sale_index']) console.log(t, JSON.stringify(await db.query(`PRAGMA index_list(${T(t)})`, { type: 'SELECT' as never })))
    for (const idx of (await db.query(`PRAGMA index_list(${T('sale_refund_items')})`, { type: 'SELECT' as never }) as any[])) console.log(idx.name, JSON.stringify(await db.query(`PRAGMA index_info("${idx.name}")`, { type: 'SELECT' as never })))
    const { listMetricsRefundedSql } = require('../../src/modules/products/infrastructure/repositories/sequelize.controller.repository')
    const parts = await (repo as any).salePartitions()
    const plan = await db.query(`EXPLAIN QUERY PLAN ${listMetricsRefundedSql(tenant, parts.slice(0, 1))}`, { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }) as any[]
    console.log('PLAN refunded:', plan.map(r => r.detail).join(' | '))
  }
  const deepPage = Array.from({ length: 20 }, (_, i) => uuid('00000000', Math.floor(PRODUCTS / 2) - i))
  if (process.argv.includes('--profile')) {
    const { rollupProductUnits, rollupGrandTotals } = require('../../src/modules/sales/infrastructure/persistence/sale-rollup')
    const { listMetricsRefundedSql } = require('../../src/modules/products/infrastructure/repositories/sequelize.controller.repository')
    const rp = { query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: 'SELECT' as never, replacements: params ?? {} }), table: T }
    const ids = (await db.query(`SELECT "idStatus" FROM ${T('order_status_types')} WHERE "state" = 4`, { type: 'SELECT' as never }) as any[]).map(r => r.idStatus)
    const parts = await (repo as any).salePartitions()
    const time = async (label: string, fn: () => Promise<unknown>) => { const ts: number[] = []; for (let i = 0; i < 5; i++) { const s0 = Date.now(); await fn(); ts.push(Date.now() - s0) } console.log(JSON.stringify({ profile: label, ms: ts })) }
    await time('salePartitions (registro)', () => (repo as any).salePartitions())
    await time('rollupProductUnits página 1', () => rollupProductUnits(rp, { productIds: page, statusIds: ids }))
    // Copia literal de la consulta anterior (antes del cambio), para compararlas sobre la misma base.
    const legacy = (ps: any[]) => `SELECT "pId", SUM("units") AS "units" FROM (${ps.map(pp => `
      SELECT l."productId" AS "pId", -ri."quantity" AS "units" FROM ${T('sale_refunds')} r
      INNER JOIN ${T('sale_refund_items')} ri ON ri."refundId" = r."id"
      INNER JOIN ${pp.index} o ON o."saleId" = r."saleId" AND o."partitionKey" = '${pp.key}'
      INNER JOIN ${T('order_status_types')} ty ON ty."idStatus" = o."idStatus"
      INNER JOIN ${pp.line} l ON l."lineId" = ri."shoppingCartId"
      WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded AND l."productId" IN (:ids)`).join(' UNION ALL ')}) lines GROUP BY "pId"`
    const { salePartitionSubset, salePartitionKeys } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.views')
    const lineParts = await salePartitionSubset(rp, await salePartitionKeys(rp, { all: true }), ['line'])
    const a = await db.query(legacy(parts), { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }) as any[]
    const b = await db.query(listMetricsRefundedSql(tenant, lineParts), { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }) as any[]
    const norm = (rows: any[]) => JSON.stringify(rows.map(r => [r.pId, Number(r.units)]).sort())
    console.log(JSON.stringify({ profile: 'equivalencia devoluciones legacy vs nueva', equal: norm(a) === norm(b), rows: a.length }))
    await time('devoluciones página 1 — ANTES (legacy)', () => db.query(legacy(parts), { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }))
    await time('devoluciones página 1 — DESPUÉS', () => db.query(listMetricsRefundedSql(tenant, lineParts), { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }))
    const planNew = await db.query(`EXPLAIN QUERY PLAN ${listMetricsRefundedSql(tenant, lineParts.slice(0, 1))}`, { type: 'SELECT' as never, replacements: { concluded: 4, ids: page } }) as any[]
    console.log('PLAN nueva:', planNew.map(r => r.detail).join(' | '))
    await time('rollupGrandTotals', () => rollupGrandTotals(rp, ids))
    await time('devoluciones totales', () => db.query(`SELECT COALESCE(SUM(ri."quantity"), 0) AS "units" FROM ${T('sale_refunds')} r INNER JOIN ${T('sale_refund_items')} ri ON ri."refundId" = r."id" INNER JOIN ${T('sale_index')} x ON x."saleId" = r."saleId" WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (:statusIds)`, { type: 'SELECT' as never, replacements: { statusIds: ids } }))
    const plan = await db.query(`EXPLAIN QUERY PLAN SELECT COALESCE(SUM(ri."quantity"), 0) AS "units" FROM ${T('sale_refunds')} r INNER JOIN ${T('sale_refund_items')} ri ON ri."refundId" = r."id" INNER JOIN ${T('sale_index')} x ON x."saleId" = r."saleId" WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (:statusIds)`, { type: 'SELECT' as never, replacements: { statusIds: ids } }) as any[]
    console.log('PLAN total refunds:', plan.map(r => r.detail).join(' | '))
    const dirty = await db.query(`SELECT COUNT(*) AS n FROM ${T('sale_rollup_dirty')}`, { type: 'SELECT' as never })
    console.log('dirty', JSON.stringify(dirty))
    const prod = await db.query(`SELECT COUNT(*) AS n FROM ${T('sale_rollup_product')}`, { type: 'SELECT' as never })
    console.log('rollup_product rows', JSON.stringify(prod))
  }
  await measure('Vendidas de la página 1 (20 productos más vendidos)', () => repo.getListMetrics(page, { sold: true, extras: false, availability: false }, STORE))
  await measure('Vendidas de una página profunda (20)', () => repo.getListMetrics(deepPage, { sold: true, extras: false, availability: false }, STORE))
  await measure('Unidades vendidas (getTotalProductsSold)', () => stock.findTotalProductsSold())

  // Consistencia contra el cálculo directo (concluidas − devueltas).
  const direct = new Map(expected)
  const refundRows = await db.query(`SELECT r."saleId" AS "saleId", ri."shoppingCartId" AS "lineId", ri."quantity" AS "quantity" FROM ${T('sale_refunds')} r JOIN ${T('sale_refund_items')} ri ON ri."refundId" = r."id"`, { type: 'SELECT' as never }) as Array<{ lineId: string, quantity: number }>
  // productId de cada línea devuelta (todas las particiones).
  const parts = await db.query(`SELECT "physicalName" FROM ${T('partition_registry')} WHERE "logicalTable" = 'sale_line'`, { type: 'SELECT' as never }).catch(() => []) as Array<{ physicalName: string }>
  const lineProduct = new Map<string, string>()
  for (const part of parts) {
    const ids = refundRows.map(r => r.lineId)
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db.query(`SELECT "lineId", "productId" FROM ${part.physicalName.startsWith(tenant) ? `"${part.physicalName}"` : T(part.physicalName)} WHERE "lineId" IN (:ids)`, { type: 'SELECT' as never, replacements: { ids: ids.slice(i, i + 500) } }).catch(() => []) as Array<{ lineId: string, productId: string }>
      for (const row of rows) lineProduct.set(row.lineId, row.productId)
    }
  }
  for (const r of refundRows) { const p = lineProduct.get(r.lineId); if (p) direct.set(p, (direct.get(p) ?? 0) - Number(r.quantity)) }
  const got = await repo.getListMetrics([...page, ...deepPage], { sold: true, extras: false, availability: false }, STORE) as Map<string, { totalSold: number }>
  const mismatches = [...page, ...deepPage].filter(id => (got.get(id)?.totalSold ?? 0) !== Math.max(0, direct.get(id) ?? 0))
  const totalDirect = [...direct.values()].reduce((a, b) => a + b, 0)
  const total = await stock.findTotalProductsSold()
  const grossDirect = [...expected.values()].reduce((a, b) => a + b, 0)
  const refundedUnits = refundRows.reduce((a, r) => a + Number(r.quantity), 0)
  const { rollupGrandTotals } = require('../../src/modules/sales/infrastructure/persistence/sale-rollup')
  const rp = { query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: 'SELECT' as never, replacements: params ?? {} }), table: T }
  const concludedIds = (await db.query(`SELECT "idStatus" FROM ${T('order_status_types')} WHERE "state" = 4`, { type: 'SELECT' as never }) as Array<{ idStatus: string }>).map(r => r.idStatus)
  const rollupUnits = (await rollupGrandTotals(rp, concludedIds)).reduce((a: number, r: { units: number }) => a + r.units, 0)
  const refundsByRepo = await db.query(`SELECT COALESCE(SUM(ri."quantity"),0) AS u, COUNT(*) AS n FROM ${T('sale_refunds')} r JOIN ${T('sale_refund_items')} ri ON ri."refundId" = r."id" JOIN ${T('sale_index')} x ON x."saleId" = r."saleId" WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (:ids)`, { type: 'SELECT' as never, replacements: { ids: concludedIds } })
  const indexConcluded = await db.query(`SELECT COUNT(*) AS n FROM ${T('sale_index')} WHERE "idStatus" IN (:ids)`, { type: 'SELECT' as never, replacements: { ids: concludedIds } })
  report({ scenario: 'diagnóstico', grossDirect, rollupUnits, refundedUnits, refundsByRepo, indexConcluded, concludedIds })
  report({ scenario: 'consistencia', ok: mismatches.length === 0 && total === totalDirect, mismatches: mismatches.length, lineProductsResolved: lineProduct.size, partitionsFound: parts.length, totalSold: total, totalDirect })
  report({ scenario: 'entorno', cpus: os.cpus()[0]?.model, node: process.version })
  await sandbox.teardown()
}

main().catch(async error => {
  console.error(error)
  await sandbox.teardown().catch(() => undefined)
  process.exit(1)
})
