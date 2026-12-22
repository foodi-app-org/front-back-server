/* eslint-disable no-console */
/**
 * Benchmark de la pantalla Productos (/products/products): listado `productFoodsAll`, indicadores
 * del catálogo y filtro de estado de inventario, ejecutando el ESQUEMA GraphQL REAL (typeDefs +
 * resolvers, sin la capa de autorización) sobre un SQLite desechable migrado con las migraciones
 * reales de comercio. No toca ninguna base del POS (isolate.js + tenant-sandbox).
 *
 * Mide p50/p95/p99, CPU por consulta, sentencias SQL por petición, tamaño de respuesta, RSS,
 * almacenamiento (dbstat), costo de escritura y WAL; compara las estrategias A/B/B+índice/C y
 * verifica la equivalencia de los indicadores contra un cálculo fila a fila con la regla del dominio.
 *
 * Uso: POS_BENCH_ROOT=<dir> TS_NODE_TRANSPILE_ONLY=true node -r ts-node/register -r tsconfig-paths/register \
 *        scripts/bench/product-inventory-summary.ts --products 100000 [--runs 40] [--history 200000]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTenantSandbox } from '../../src/modules/cash_management/__tests__/support/tenant-sandbox'

// Aislamiento antes de cargar módulos de la app o abrir SQLite (ver isolate.js).
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./isolate').isolate({})
// Semillas que leen del entorno (isolate vacía el entorno): mismos valores de prueba que jest.isolation.setup.ts.
process.env.REGION = process.env.REGION ?? '0c0c0c0c-0000-4000-8000-000000000057'
process.env.DEFAULT_CATEGORY = process.env.DEFAULT_CATEGORY ?? 'General'

const arg = (name: string, fallback: number): number => {
  const index = process.argv.indexOf(`--${name}`)
  return index > 0 ? Number(process.argv[index + 1]) : fallback
}
const PRODUCTS = arg('products', 10000)
const RUNS = arg('runs', 40)
const HISTORY = arg('history', Math.min(2_000_000, PRODUCTS * 2))
const ACTIVE_RESERVATIONS = arg('active', 300)
const WRITE_BATCH = arg('write-batch', 1000)
const CONCURRENCY_MS = arg('concurrency-ms', 6000)
const STORE = 'b3e1c2d4-5f60-4a7b-8c9d-0e1f2a3b4c5d'
const OWNER = 'c4f2d3e5-6071-4b8c-9dae-1f203b4c5d6e'
const THRESHOLD = 5

const BASES = ['Arroz', 'Aceite', 'Azúcar', 'Café', 'Queso', 'Pan', 'Leche', 'Harina', 'Jabón', 'Atún', 'Piña', 'Pollo', 'Carne', 'Cerveza', 'Gaseosa', 'Agua', 'Panela', 'Arepa', 'Avena', 'Galletas']
const BRANDS = ['Diana', 'Roa', 'Colanta', 'Alpina', 'Ramo', 'Zenú', 'Postobón', 'Noel', 'Doria']
let seed = 20261220
const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
const uuid = (prefix: string, i: number): string => `${prefix}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const CATEGORIES = Array.from({ length: 200 }, (_, i) => uuid('0000000c', i + 1))
// Categorías de tamaños muy distintos (Zipf aproximado): la 1 tiene ~16 %, la 200 casi nada.
const zipfCategory = (): string => CATEGORIES[Math.min(CATEGORIES.length - 1, Math.floor(Math.pow(random(), 2.2) * CATEGORIES.length))]

const sandbox = createTenantSandbox(STORE, { id: OWNER })

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]
const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d
const results: Record<string, unknown>[] = []
const report = (row: Record<string, unknown>): void => { const full = { products: PRODUCTS, ...row }; results.push(full); console.log(JSON.stringify(full)) }

let statements = 0
let trace: string[] | null = null

async function measure (phase: string, scenario: string, fn: () => Promise<unknown>, runs = RUNS): Promise<void> {
  statements = 0
  const t0 = process.hrtime.bigint()
  const first = await fn() // primera ejecución: planes y páginas aún no calientes en esta conexión
  const coldMs = Number(process.hrtime.bigint() - t0) / 1e6
  const perRequest = statements
  const bytes = Buffer.byteLength(JSON.stringify(first ?? null))
  const times: number[] = []
  const cpu0 = process.cpuUsage()
  for (let i = 0; i < runs; i++) {
    const s = process.hrtime.bigint()
    await fn()
    times.push(Number(process.hrtime.bigint() - s) / 1e6)
  }
  const cpu = process.cpuUsage(cpu0)
  times.sort((a, b) => a - b)
  report({ phase, scenario, runs, firstMs: round(coldMs), p50: round(percentile(times, 0.5)), p95: round(percentile(times, 0.95)), p99: round(percentile(times, 0.99)), cpuMsPerQuery: round((cpu.user + cpu.system) / 1000 / runs), sqlPerRequest: perRequest, responseKB: round(bytes / 1024, 1), maxRssMB: round(process.resourceUsage().maxRSS / 1024, 1) })
}

async function main (): Promise<void> {
  await sandbox.setup()
  const { connect, models } = sandbox.db
  const db = connect()
  const tenant = sandbox.db.tenant
  const products = `"${tenant}.product_models"`
  const reservations = `"${tenant}.inventory_reservations"`
  ;(db as any).options.logging = (sql: string) => { statements += 1; trace?.push(String(sql).slice(0, 220)) }
  ;(db as any).options.benchmark = false
  const dbFile = path.join(process.env.HOME ?? '', String(process.env.PATH_EXTERNAL_OS), 'database.sqlite')
  const fileSize = (file: string): number => (fs.existsSync(file) ? fs.statSync(file).size : 0)
  const sizeOf = async (pattern: string): Promise<number> =>
    Number(((await db.query('SELECT coalesce(sum(pgsize), 0) AS b FROM dbstat WHERE name LIKE :p', { type: 'SELECT' as never, replacements: { p: pattern } })) as Array<{ b: number }>)[0].b)

  // ── Carga sintética ──
  const raw = await (db as any).connectionManager.getConnection({})
  const exec = (sql: string, params: unknown[] = []): Promise<void> => new Promise((resolve, reject) => raw.run(sql, params, (e: Error | null) => (e ? reject(e) : resolve())))
  const t0 = Date.now()
  await exec('BEGIN')
  const columns = ['pId', 'idStore', 'id', 'carProId', 'pName', 'pCode', 'ProBarCode', 'ProPrice', 'ProDescuento', 'pState', 'poPriority', 'stock', 'manageStock', 'minStock', 'maxStock', 'taxCode', 'sTateLogistic', 'ProDescription', 'createdAt', 'updatedAt']
  const insert = raw.prepare(`INSERT INTO ${products} (${columns.map(c => `"${c}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
  const base = Date.UTC(2024, 0, 1)
  for (let i = 1; i <= PRODUCTS; i++) {
    const r = random()
    const state = r < 0.9 ? 1 : 0 // 10 % archivados (pState 0)
    const managed = random() < 0.7 ? 1 : 0
    const sr = random()
    // Existencias: 8 % agotados, 12 % bajos, 5 % sobre stock, resto disponibles.
    const stock = sr < 0.08 ? 0 : sr < 0.2 ? 1 + Math.floor(random() * 5) : 6 + Math.floor(random() * 400)
    const minStock = random() < 0.3 ? 1 + Math.floor(random() * 20) : 0
    const maxStock = random() < 0.1 ? 50 + Math.floor(random() * 100) : null
    const stamp = new Date(base + i * 30_000).toISOString().replace('T', ' ').replace('Z', ' +00:00')
    insert.run([uuid('00000000', i), STORE, OWNER, zipfCategory(), `${pick(BASES)} ${pick(BRANDS)} ${i}`, `SKU-${i}`, `77${String(i).padStart(11, '0')}`,
      500 + Math.floor(random() * 199_500) + (random() < 0.3 ? 0.5 : 0), random() < 0.15 ? 10 : 0, state, 1, stock, managed, minStock, maxStock,
      random() < 0.4 ? null : 'IVA19', 1, 'Producto sintético de rendimiento', stamp, stamp])
  }
  await new Promise(resolve => insert.finalize(resolve))
  // Historial de reservas (mesas ya cobradas/liberadas) + reservas activas (mesas abiertas).
  const rcols = ['reservationId', 'idStore', 'unitType', 'unitId', 'sourceType', 'sourceId', 'sessionId', 'tableId', 'quantity', 'consumedQty', 'releasedQty', 'status', 'createdBy', 'createdAt', 'updatedAt']
  const rins = raw.prepare(`INSERT INTO ${reservations} (${rcols.map(c => `"${c}"`).join(',')}) VALUES (${rcols.map(() => '?').join(',')})`)
  const now = new Date().toISOString()
  for (let i = 1; i <= HISTORY + ACTIVE_RESERVATIONS; i++) {
    const active = i > HISTORY
    const qty = 1 + Math.floor(random() * 3)
    const product = 1 + Math.floor(random() * PRODUCTS)
    rins.run([uuid('0000000e', i), STORE, random() < 0.9 ? 'PRODUCT' : 'EXTRA', uuid('00000000', product), 'TAB_LINE', uuid('0000000f', i), uuid('0000000a', i % 997), uuid('0000000b', i % 40),
      qty, active ? 0 : (random() < 0.8 ? qty : 0), active ? 0 : (random() < 0.8 ? 0 : qty), active ? 'ACTIVE' : (random() < 0.8 ? 'CONSUMED' : 'RELEASED'), OWNER, now, now])
  }
  await new Promise(resolve => rins.finalize(resolve))
  await exec('COMMIT')
  await (db as any).connectionManager.releaseConnection(raw)
  report({ phase: 'setup', scenario: 'carga de datos', ms: Date.now() - t0, history: HISTORY, active: ACTIVE_RESERVATIONS })
  await db.query('ANALYZE')
  await db.query('PRAGMA wal_checkpoint(TRUNCATE)')

  // ── Esquema GraphQL real ──
  const { makeExecutableSchema } = require('@graphql-tools/schema')
  const { graphql } = require('graphql')
  const { typeDefs } = require('../../src/shared/infrastructure/graphql/typeDefs')
  const resolvers = require('../../src/shared/infrastructure/graphql/resolvers').default
  const schema = makeExecutableSchema({ typeDefs, resolvers })
  const run = async (source: string, variableValues: Record<string, unknown> = {}): Promise<unknown> => {
    // Contexto nuevo por petición: las cachés por request (reservas, perfil fiscal) se rehacen como en producción.
    const result = await graphql({ schema, source, variableValues, contextValue: { restaurant: STORE, User: { id: OWNER } } })
    if (result.errors?.length) throw new Error(result.errors.map((e: Error) => e.message).join('; '))
    return result.data
  }
  const FIELDS = `pId pName pCode ProBarCode ProImage ProPrice ProDescuento ProDescription ProOutstanding ProDelivery ValueDelivery
    getOneTags { nameTag } vat taxPreview { code label } stock manageStock minStock maxStock stockStatus reservedStock availableStock
    shortageStock carProId pState createdAt updatedAt totalSold extrasCount getAllAvailableProduct { dayAvailable startDate endDate }`
  const LIST = `query productsInventory($search: String, $page: Int, $max: Int, $categories: [ID], $taxUnclassified: Boolean, $stockStatus: ProductInventoryFilter) {
    productFoodsAll(search: $search, page: $page, max: $max, categories: $categories, taxUnclassified: $taxUnclassified, stockStatus: $stockStatus) {
      pagination { totalRecords totalPages currentPage } data { ${FIELDS} } } }`
  const OLD_TOTALS = 'query productsInventoryTotals { getTotalProductsInStock getTotalProductsSold }'
  const NEW_TOTALS = 'query productsInventoryTotals { getTotalProductsSold }'
  const SUMMARY = `query productInventorySummary($search: String, $categories: [ID], $taxUnclassified: Boolean) {
    productInventorySummary(search: $search, categories: $categories, taxUnclassified: $taxUnclassified) {
      total managed unmanaged available lowStock outOfStock overStock stockValue } }`

  const { loadActiveReservations } = require('../../src/modules/stock/infrastructure/reservations/availability.loader')
  const { SequelizeProductRepository } = require('../../src/modules/products/infrastructure/repositories/sequelize.controller.repository')
  const { inventorySummaryAggregates, physicalStatusSql } = require('../../src/modules/products/infrastructure/repositories/product-inventory-summary.sql')
  const { resolveSellableStatus } = require('../../src/modules/products/domain/services/inventory-summary.service')
  const repository = new SequelizeProductRepository(tenant)
  const bigCategory = CATEGORIES[0]
  const smallCategory = CATEGORIES[150]

  if (process.argv.includes('--trace')) {
    await run(LIST, { page: 1, max: 20 })
    trace = []
    await run(LIST, { page: 1, max: 20 })
    console.log(trace.join('\n'))
    trace = null
    process.exit(0)
  }

  // ── ANTES: lo que pide hoy la pantalla al abrir (listado página 1 + totales) ──
  await measure('antes', 'GraphQL listado página 1 (20)', () => run(LIST, { page: 1, max: 20 }))
  await measure('antes', 'GraphQL totales (InStock + Sold)', () => run(OLD_TOTALS))
  await measure('antes', 'reservas activas (sin índice de estado)', () => loadActiveReservations(STORE))
  await measure('antes', 'GraphQL página profunda (50 %)', () => run(LIST, { page: Math.max(1, Math.floor(PRODUCTS * 0.45 / 20)), max: 20 }))
  await measure('antes', 'GraphQL búsqueda código de barras exacto', () => run(LIST, { search: `77${String(Math.floor(PRODUCTS * 0.73)).padStart(11, '0')}`, page: 1, max: 20 }))
  await measure('antes', 'GraphQL búsqueda SKU exacto', () => run(LIST, { search: `SKU-${Math.floor(PRODUCTS * 0.41)}`, page: 1, max: 20 }))
  await measure('antes', 'GraphQL búsqueda frecuente "arroz"', () => run(LIST, { search: 'arroz', page: 1, max: 20 }))

  // ── Estrategias para los indicadores correctos (todo el catálogo filtrado) ──
  const scopes: Array<[string, Record<string, unknown>]> = [
    ['sin filtros', {}],
    ['categoría grande', { categories: [bigCategory] }],
    ['categoría pequeña', { categories: [smallCategory] }],
    ['búsqueda "arroz"', { search: 'arroz' }],
    ['sin categoría fiscal', { taxUnclassified: true }]
  ]
  const whereSql = (scope: Record<string, unknown>): string => [
    '+"pState" > 0',
    ...(scope.categories ? [`"carProId" = '${(scope.categories as string[])[0]}'`] : []),
    ...(scope.taxUnclassified ? ['"taxCode" IS NULL'] : [])
  ].join(' AND ')
  const strategyA = async (scope: Record<string, unknown>) => {
    // A: una consulta por indicador (lo que haría un resolver por campo).
    const out: Record<string, unknown> = {}
    for (const [alias, expression] of inventorySummaryAggregates(THRESHOLD)) {
      const filter = alias === 'total' ? '' : ` AND ${alias === 'stockValue' ? '"manageStock" AND "stock" > 0' : physicalStatusSql(({ managed: 'MANAGED', unmanaged: 'UNMANAGED', outOfStock: 'OUT_OF_STOCK', lowStock: 'LOW_STOCK', overStock: 'OVERSTOCK', available: 'AVAILABLE' } as Record<string, string>)[alias] as never, THRESHOLD)}`
      const select = alias === 'stockValue' ? 'SUM(COALESCE("ProPrice",0) * "stock")' : 'COUNT(*)'
      void expression
      out[alias] = ((await db.query(`SELECT ${select} AS v FROM ${products} WHERE ${whereSql(scope)}${filter}`, { type: 'SELECT' as never })) as Array<{ v: number }>)[0].v
    }
    return out
  }
  for (const [label, scope] of scopes.filter(([, s]) => !s.search)) {
    await measure('estrategia A', `una consulta por indicador (7) — ${label}`, () => strategyA(scope), Math.max(5, Math.floor(RUNS / 4)))
  }
  for (const [label, scope] of scopes) {
    await measure('estrategia B', `agregación condicional (repositorio) — ${label}`, () => repository.getInventorySummary(STORE, scope.search as string | undefined, scope))
  }
  for (const [label, scope] of scopes) {
    await measure('después', `GraphQL productInventorySummary — ${label}`, () => run(SUMMARY, scope))
  }

  // B + índice cubriente: el recorrido lee el índice en vez de las filas anchas.
  const tableBytes = await sizeOf(`${tenant}.product_models`)
  const coverName = `bench_${tenant.replace(/[^a-z0-9]/gi, '').slice(0, 12)}_inv_cover`
  const ic0 = Date.now()
  await db.query(`CREATE INDEX "${coverName}" ON ${products} ("pState", "carProId", "manageStock", "stock", "minStock", "maxStock", "ProPrice", "taxCode")`)
  const coverMs = Date.now() - ic0
  await db.query('ANALYZE')
  const coverBytes = await sizeOf(coverName)
  report({ phase: 'almacenamiento', scenario: 'índice cubriente (MB)', tablaProductosMB: round(tableBytes / 1048576), indiceMB: round(coverBytes / 1048576), extraPct: round((coverBytes / tableBytes) * 100, 1), creacionMs: coverMs })
  for (const [label, scope] of scopes) {
    await measure('estrategia B+índice', `agregación condicional + índice cubriente — ${label}`, () => repository.getInventorySummary(STORE, scope.search as string | undefined, scope))
  }
  const plan = (await db.query(`EXPLAIN QUERY PLAN SELECT ${inventorySummaryAggregates(THRESHOLD).map(([a, e]) => `${e} AS "${a}"`).join(', ')} FROM ${products} WHERE ${whereSql({})}`, { type: 'SELECT' as never })) as Array<{ detail: string }>
  report({ phase: 'plan', scenario: 'agregado con índice cubriente', plan: plan.map(p => p.detail).join(' | ') })

  // Escritura con y sin el índice cubriente (lote de stock, como una recepción/venta masiva).
  const model = models.Product.schema(tenant)
  const ids = Array.from({ length: WRITE_BATCH }, (_, i) => uuid('00000000', 1 + Math.floor((i * PRODUCTS) / WRITE_BATCH)))
  const writeRound = async (label: string): Promise<void> => {
    await db.query('PRAGMA wal_checkpoint(TRUNCATE)')
    const c0 = process.cpuUsage()
    const s = process.hrtime.bigint()
    await db.transaction(transaction => model.update({ stock: (require('sequelize').literal)('"stock" + 1') }, { where: { pId: ids }, transaction }))
    const ms = Number(process.hrtime.bigint() - s) / 1e6
    const c = process.cpuUsage(c0)
    // Ventas de a una (transacción por fila), como el POS.
    const s2 = process.hrtime.bigint()
    for (const id of ids.slice(0, 200)) await db.transaction(transaction => model.update({ stock: (require('sequelize').literal)('"stock" - 1') }, { where: { pId: id }, transaction }))
    const single = Number(process.hrtime.bigint() - s2) / 1e6 / 200
    report({ phase: 'escritura', scenario: `stock ×${WRITE_BATCH} en una transacción (${label})`, ms: round(ms), usPerRow: round((ms * 1000) / WRITE_BATCH, 1), cpuMs: round((c.user + c.system) / 1000), walMB: round(fileSize(`${dbFile}-wal`) / 1048576, 2), msPorVentaIndividual: round(single, 3) })
  }
  await writeRound('con índice cubriente')
  await db.query(`DROP INDEX "${coverName}"`)
  await writeRound('sin índice cubriente')

  // C: contadores persistentes por trigger (solo para medir su costo de escritura y de lectura).
  await db.query(`CREATE TABLE "${tenant}.bench_inv_counters" ("id" INTEGER PRIMARY KEY, "managed" INTEGER, "value" REAL)`)
  await db.query(`INSERT INTO "${tenant}.bench_inv_counters" SELECT 1, ${inventorySummaryAggregates(THRESHOLD).find(([a]) => a === 'managed')![1]}, ${inventorySummaryAggregates(THRESHOLD).find(([a]) => a === 'stockValue')![1]} FROM ${products} WHERE +"pState" > 0`)
  await db.query(`CREATE TRIGGER "bench_inv_counters_au" AFTER UPDATE OF "stock", "manageStock", "ProPrice", "pState" ON ${products} BEGIN
    UPDATE "${tenant}.bench_inv_counters" SET
      "managed" = "managed" + (CASE WHEN NEW."pState" > 0 AND NEW."manageStock" THEN 1 ELSE 0 END) - (CASE WHEN OLD."pState" > 0 AND OLD."manageStock" THEN 1 ELSE 0 END),
      "value" = "value" + (CASE WHEN NEW."pState" > 0 AND NEW."manageStock" AND NEW."stock" > 0 THEN COALESCE(NEW."ProPrice",0) * NEW."stock" ELSE 0 END)
                        - (CASE WHEN OLD."pState" > 0 AND OLD."manageStock" AND OLD."stock" > 0 THEN COALESCE(OLD."ProPrice",0) * OLD."stock" ELSE 0 END)
    WHERE "id" = 1; END`)
  await writeRound('con trigger de contadores (C)')
  await measure('estrategia C', 'lectura de contadores persistentes (solo catálogo completo)', () => db.query(`SELECT "managed", "value" FROM "${tenant}.bench_inv_counters" WHERE "id" = 1`, { type: 'SELECT' as never }))
  await db.query('DROP TRIGGER "bench_inv_counters_au"')
  await db.query(`DROP TABLE "${tenant}.bench_inv_counters"`)

  // ── DESPUÉS: filtro de estado en el servidor y totales sin la consulta sin uso ──
  await measure('después', 'GraphQL totales (solo Sold)', () => run(NEW_TOTALS))
  for (const status of ['LOW_STOCK', 'OUT_OF_STOCK', 'OVERSTOCK', 'AVAILABLE', 'UNMANAGED', 'MANAGED']) {
    await measure('después', `GraphQL listado página 1 filtro ${status}`, () => run(LIST, { page: 1, max: 20, stockStatus: status }))
  }
  await measure('después', 'GraphQL listado OVERSTOCK página profunda (último 10 %)', async () => {
    const first = await run(LIST, { page: 1, max: 20, stockStatus: 'OVERSTOCK' }) as any
    const pages = first.productFoodsAll.pagination.totalPages
    return run(LIST, { page: Math.max(1, Math.floor(pages * 0.9)), max: 20, stockStatus: 'OVERSTOCK' })
  }, Math.max(5, Math.floor(RUNS / 4)))
  await measure('después', 'GraphQL listado LOW_STOCK + categoría pequeña', () => run(LIST, { page: 1, max: 20, stockStatus: 'LOW_STOCK', categories: [smallCategory] }))

  // Índice parcial de reservas activas (candidato): lectura por petición y costo de escritura.
  const resIdx = `bench_${tenant.replace(/[^a-z0-9]/gi, '').slice(0, 12)}_res_active`
  await db.query(`CREATE INDEX "${resIdx}" ON ${reservations} ("unitType", "unitId", "quantity", "consumedQty", "releasedQty") WHERE "status" = 'ACTIVE'`)
  await db.query('ANALYZE')
  await measure('después', 'reservas activas (índice parcial ACTIVE)', () => loadActiveReservations(STORE))
  await measure('después', 'GraphQL listado página 1 (20) con índice parcial', () => run(LIST, { page: 1, max: 20 }))
  report({ phase: 'almacenamiento', scenario: 'índice parcial de reservas (KB)', kb: round((await sizeOf(resIdx)) / 1024, 1) })

  // ── Consistencia: indicadores y filtro contra la regla del dominio fila a fila ──
  const reserved = new Map<string, number>()
  for (const [key, qty] of await loadActiveReservations(STORE) as Map<string, number>) if (key.startsWith('PRODUCT:') && qty > 0) reserved.set(key.slice(8), qty)
  for (const [label, scope] of scopes.filter(([, s]) => !s.search)) {
    const expected = { total: 0, managed: 0, unmanaged: 0, available: 0, lowStock: 0, outOfStock: 0, overStock: 0, stockValue: 0 }
    const key = { AVAILABLE: 'available', LOW_STOCK: 'lowStock', OUT_OF_STOCK: 'outOfStock', OVERSTOCK: 'overStock' } as const
    let offset = 0
    for (;;) {
      const rows = (await db.query(`SELECT "pId", "stock", "manageStock", "minStock", "maxStock", "ProPrice" FROM ${products} WHERE ${whereSql(scope)} ORDER BY rowid LIMIT 20000 OFFSET ${offset}`, { type: 'SELECT' as never })) as Array<any>
      if (rows.length === 0) break
      offset += rows.length
      for (const row of rows) {
        const managed = Number(row.manageStock) === 1
        const status = resolveSellableStatus({ ...row, manageStock: managed }, reserved.get(row.pId) ?? 0, THRESHOLD) as keyof typeof key | 'UNMANAGED'
        expected.total += 1
        if (!managed) { expected.unmanaged += 1; continue }
        expected.managed += 1
        expected[key[status as keyof typeof key]] += 1
        if (Number(row.stock) > 0) expected.stockValue += Number(row.ProPrice) * Number(row.stock)
      }
    }
    expected.stockValue = Math.round(expected.stockValue * 100) / 100
    const got = (await run(SUMMARY, scope) as any).productInventorySummary
    const diff = Object.keys(expected).filter(k => Math.abs(Number(got[k]) - Number((expected as any)[k])) > (k === 'stockValue' ? 0.01 : 0))
    const filterCounts: Record<string, number> = {}
    for (const status of ['LOW_STOCK', 'OUT_OF_STOCK', 'OVERSTOCK', 'AVAILABLE', 'UNMANAGED', 'MANAGED']) {
      filterCounts[status] = (await run(LIST, { ...scope, page: 1, max: 1, stockStatus: status }) as any).productFoodsAll.pagination.totalRecords
    }
    const filterDiff = [['LOW_STOCK', 'lowStock'], ['OUT_OF_STOCK', 'outOfStock'], ['OVERSTOCK', 'overStock'], ['AVAILABLE', 'available'], ['UNMANAGED', 'unmanaged'], ['MANAGED', 'managed']]
      .filter(([f, k]) => filterCounts[f] !== (expected as any)[k]).map(([f]) => f)
    report({ phase: 'consistencia', scenario: label, ok: diff.length === 0 && filterDiff.length === 0, diff, filterDiff, expected, got })
  }

  // ── Concurrencia: ventas (transacción por fila) mientras se leen indicadores y páginas ──
  {
    const stopAt = Date.now() + CONCURRENCY_MS
    const reads: number[] = []
    const writes: number[] = []
    const reader = async (): Promise<void> => {
      let i = 0
      while (Date.now() < stopAt) {
        const s = process.hrtime.bigint()
        await (i++ % 2 === 0 ? run(SUMMARY, {}) : run(LIST, { page: 1 + (i % 50), max: 20 }))
        reads.push(Number(process.hrtime.bigint() - s) / 1e6)
      }
    }
    const writer = async (): Promise<void> => {
      let i = 0
      while (Date.now() < stopAt) {
        const s = process.hrtime.bigint()
        await db.transaction(transaction => model.update({ stock: (require('sequelize').literal)('"stock" + 1') }, { where: { pId: ids[i++ % ids.length] }, transaction }))
        writes.push(Number(process.hrtime.bigint() - s) / 1e6)
      }
    }
    await db.query('PRAGMA wal_checkpoint(TRUNCATE)')
    await Promise.all([reader(), reader(), writer()])
    reads.sort((a, b) => a - b); writes.sort((a, b) => a - b)
    report({ phase: 'concurrencia', scenario: `2 lectores + 1 escritor, ${CONCURRENCY_MS} ms (mismo proceso)`, lecturas: reads.length, lecturaP50: round(percentile(reads, 0.5)), lecturaP95: round(percentile(reads, 0.95)), escrituras: writes.length, escrituraP50: round(percentile(writes, 0.5)), escrituraP95: round(percentile(writes, 0.95)), walMB: round(fileSize(`${dbFile}-wal`) / 1048576, 2) })
  }

  const out = path.join(process.env.BENCH_OUT ?? os.tmpdir(), `product-inventory-summary-${PRODUCTS}.json`)
  fs.writeFileSync(out, JSON.stringify({ sqlite: ((await db.query('SELECT sqlite_version() AS v', { type: 'SELECT' as never })) as Array<{ v: string }>)[0].v, node: process.version, platform: `${process.platform}-${process.arch}`, cpus: os.cpus()[0]?.model, results }, null, 2))
  console.log(`[bench] ${out}`)
  await sandbox.teardown()
}

main().catch(async error => {
  console.error(error)
  await sandbox.teardown().catch(() => undefined)
  process.exit(1)
})
