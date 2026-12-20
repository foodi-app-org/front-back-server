/* eslint-disable no-console */
/**
 * Benchmark de `productFoodsAll` (repositorio REAL `getAll` + Sequelize) antes y después de la
 * migración 20261212100000-product-catalog-search, sobre un SQLite desechable migrado con las
 * migraciones reales de comercio. No toca ninguna base del POS.
 *
 * "Antes" = misma ruta de código previa (GenericService con búsqueda `LIKE` sobre pName/pId) sin
 * el índice (createdAt, pId) ni FTS5. "Después" = repositorio actual con la migración aplicada.
 *
 * Mide p50/p95/p99 por escenario, CPU (user+sys) por consulta, RSS pico, almacenamiento extra
 * (dbstat), costo de escritura (alta/renombre/stock/baja en lote) con y sin triggers, tamaño del
 * WAL tras el lote y tiempo de la carga inicial del índice.
 *
 * Uso: TS_NODE_TRANSPILE_ONLY=true node -r ts-node/register -r tsconfig-paths/register \
 *        scripts/bench/product-catalog-search.ts --products 100000 [--runs 60] [--before-runs 15]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTenantSandbox } from '../../src/modules/cash_management/__tests__/support/tenant-sandbox'

// Aislamiento antes de cargar módulos de la app o abrir SQLite (ver isolate.js).
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./isolate').isolate({})

const arg = (name: string, fallback: number): number => {
  const index = process.argv.indexOf(`--${name}`)
  return index > 0 ? Number(process.argv[index + 1]) : fallback
}
const PRODUCTS = arg('products', 10000)
const RUNS = arg('runs', 60)
const BEFORE_RUNS = arg('before-runs', 15)
const WRITE_BATCH = arg('write-batch', 1000)
const STORE = 'b3e1c2d4-5f60-4a7b-8c9d-0e1f2a3b4c5d'
const OWNER = 'c4f2d3e5-6071-4b8c-9dae-1f203b4c5d6e'
const PAGE = 100

const BASES = ['Arroz', 'Aceite', 'Azúcar', 'Árbol de tomate', 'Ñame', 'Café', 'Queso', 'Pan', 'Leche', 'Harina', 'Jabón', 'Atún', 'Piña', 'Plátano', 'Pollo', 'Carne', 'Cerveza', 'Gaseosa', 'Agua', 'Panela', 'Arepa', 'Arveja', 'Avena', 'Ají', 'Ñoquis', 'Galletas', 'Éclair', 'Yuca', 'Zanahoria', 'Mantequilla']
const BRANDS = ['Diana', 'Roa', 'Colanta', 'Alpina', 'Ramo', 'Zenú', 'Postobón', 'Bavaria', 'Noel', 'La Constancia', 'Doria', 'Éxito']
const SIZES = ['250 g', '500 g', '1 kg', '5 kg', '300 ml', '1 L', '2,5 L', 'x6', 'x12', 'x24']
let seed = 20261212
const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
const uuid = (i: number): string => {
  const hex = i.toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${hex}`
}

const sandbox = createTenantSandbox(STORE, { id: OWNER })

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]
const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d
const results: Record<string, unknown>[] = []
const report = (row: Record<string, unknown>): void => { results.push(row); console.log(JSON.stringify(row)) }

async function measure (phase: string, scenario: string, runs: number, fn: () => Promise<unknown>): Promise<void> {
  await fn() // calentamiento: mide caché caliente; la carga en frío se reporta aparte
  const times: number[] = []
  const cpu0 = process.cpuUsage()
  for (let i = 0; i < runs; i++) {
    const t0 = process.hrtime.bigint()
    await fn()
    times.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const cpu = process.cpuUsage(cpu0)
  times.sort((a, b) => a - b)
  report({ products: PRODUCTS, phase, scenario, runs, p50: round(percentile(times, 0.5)), p95: round(percentile(times, 0.95)), p99: round(percentile(times, 0.99)), cpuMsPerQuery: round((cpu.user + cpu.system) / 1000 / runs), maxRssMB: round(process.resourceUsage().maxRSS / 1024, 1) })
}

async function main (): Promise<void> {
  await sandbox.setup()
  const { connect, models } = sandbox.db
  const db = connect()
  const tenant = sandbox.db.tenant
  const table = `"${tenant}.product_models"`
  const qi = db.getQueryInterface()
  const migration = require('../../src/modules/products/infrastructure/db/sequelize/migrations/ddl/20261212100000-product-catalog-search')
  const { SequelizeProductRepository } = require('../../src/modules/products/infrastructure/repositories/sequelize.controller.repository')
  const { GenericService } = require('../../src/shared/infrastructure/persistence')
  const { literal, Op, where: sqlWhere } = require('sequelize')
  const dbFile = path.join(process.env.HOME ?? '', String(process.env.PATH_EXTERNAL_OS), 'database.sqlite')
  const fileSize = (file: string): number => (fs.existsSync(file) ? fs.statSync(file).size : 0)

  // ── Carga: sin índice de texto, como un comercio existente antes de la migración ──
  await migration.down(qi, tenant)
  const raw = await (db as any).connectionManager.getConnection({})
  const exec = (sql: string, params: unknown[] = []): Promise<void> => new Promise((resolve, reject) => raw.run(sql, params, (e: Error | null) => (e ? reject(e) : resolve())))
  const t0 = Date.now()
  await exec('BEGIN')
  const columns = ['pId', 'idStore', 'id', 'pName', 'pCode', 'ProBarCode', 'ProPrice', 'pState', 'poPriority', 'stock', 'manageStock', 'sTateLogistic', 'ProDescription', 'createdAt', 'updatedAt']
  const statement = raw.prepare(`INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
  const base = Date.UTC(2025, 0, 1)
  for (let i = 1; i <= PRODUCTS; i++) {
    const state = random() < 0.9 ? 1 : random() < 0.5 ? 0 : -1
    const name = `${pick(BASES)} ${pick(BRANDS)} ${pick(SIZES)} ${i}`
    const casing = random()
    const stamp = new Date(base + i * 1000).toISOString().replace('T', ' ').replace('Z', ' +00:00')
    statement.run([uuid(i), STORE, OWNER, casing < 0.1 ? name.toUpperCase() : casing < 0.2 ? name.toLowerCase() : name, `SKU-${i}`, `77${String(i).padStart(11, '0')}`, 1000 + (i % 500), state, 1, 10, 1, 1, 'Producto de prueba de rendimiento', stamp, stamp])
  }
  await new Promise(resolve => statement.finalize(resolve))
  await exec('COMMIT')
  await (db as any).connectionManager.releaseConnection(raw)
  report({ products: PRODUCTS, phase: 'setup', scenario: 'carga de datos', ms: Date.now() - t0 })
  await db.query('ANALYZE')

  const probe = Math.max(1, Math.floor(PRODUCTS * 0.73))
  const scenarios: Array<[string, string | undefined, number]> = [
    ['listado página 1', undefined, 1],
    ['listado página profunda (offset 50% o 50.000)', undefined, Math.floor(Math.min(PRODUCTS * 0.5, 50000) / PAGE)],
    ['parcial frecuente "arroz"', 'arroz', 1],
    ['parcial frecuente mayúsculas/acentos "CAFÉ"', 'CAFÉ', 1],
    ['parcial raro (nombre+número único)', `${probe}`, 1],
    ['parcial sin coincidencias "xyzqw"', 'xyzqw', 1],
    ['código de barras exacto', `77${String(probe).padStart(11, '0')}`, 1],
    ['SKU exacto', `SKU-${probe}`, 1],
    ['corta 2 caracteres "ar"', 'ar', 1],
    ['corta 1 carácter "ñ"', 'ñ', 1]
  ]

  // ── ANTES: ruta previa (GenericService + LIKE en pName/pId), sin índices nuevos ──
  const generic = new GenericService(models.Product)
  const before = (search: string | undefined, page: number) => generic.getAll({
    searchFields: ['pName', 'pId'], pagination: { page, max: PAGE }, idStore: STORE,
    where: { [Op.and]: [sqlWhere(literal('+"pState"'), Op.gt, 0)], ...(search ? { search } : {}) }
  })
  for (const [scenario, search, page] of scenarios) await measure('antes', scenario, BEFORE_RUNS, () => before(search, page))

  // ── Migración: índice (createdAt, pId) + FTS5 (carga inicial) ──
  const sizeOf = async (pattern: string): Promise<number> =>
    Number(((await db.query('SELECT coalesce(sum(pgsize), 0) AS b FROM dbstat WHERE name LIKE :p', { type: 'SELECT' as never, replacements: { p: pattern } })) as Array<{ b: number }>)[0].b)
  const baseBytes = await sizeOf(`${tenant}.product_models`)
  const m0 = Date.now()
  const cpuMig = process.cpuUsage()
  await migration.up(qi, tenant)
  const migCpu = process.cpuUsage(cpuMig)
  report({ products: PRODUCTS, phase: 'migración', scenario: 'índice (createdAt,pId) + FTS5 rebuild', ms: Date.now() - m0, cpuMs: round((migCpu.user + migCpu.system) / 1000), walMB: round(fileSize(`${dbFile}-wal`) / 1048576, 1) })
  const ftsBytes = await sizeOf(`${tenant}.product_name_fts%`)
  const createdIdx = (await db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'pcs_%_created'", { type: 'SELECT' as never })) as Array<{ name: string }>
  const createdBytes = await sizeOf(createdIdx[0]?.name ?? '-')
  report({ products: PRODUCTS, phase: 'almacenamiento', scenario: 'MB', tablaProductos: round(baseBytes / 1048576), fts5: round(ftsBytes / 1048576), indiceCreatedAt: round(createdBytes / 1048576), extraPct: round(((ftsBytes + createdBytes) / baseBytes) * 100, 1) })

  // ── DESPUÉS: repositorio actual ──
  const repository = new SequelizeProductRepository(tenant)
  for (const [scenario, search, page] of scenarios) await measure('después', scenario, RUNS, () => repository.getAll(STORE, { page, max: PAGE }, search, undefined))
  // Keyset (cursor) de GenericService para la misma página profunda: solo evaluación.
  const deepOffset = Math.floor(Math.min(PRODUCTS * 0.5, 50000) / PAGE) * PAGE
  const [anchor] = (await db.query(`SELECT "createdAt", "pId" FROM ${table} WHERE +"pState" > 0 ORDER BY "createdAt" DESC, "pId" DESC LIMIT 1 OFFSET ${deepOffset}`, { type: 'SELECT' as never })) as Array<{ createdAt: string, pId: string }>
  const cursor = Buffer.from(JSON.stringify({ createdAt: anchor.createdAt, id: anchor.pId })).toString('base64')
  await measure('después', 'cursor keyset a la misma profundidad (sin COUNT)', RUNS, () => generic.getAll({
    searchFields: ['pName'], pagination: { mode: 'cursor', max: PAGE, cursor }, idStore: STORE,
    where: { [Op.and]: [sqlWhere(literal('+"pState"'), Op.gt, 0)] }
  }))

  // ── Escritura: lote de WRITE_BATCH en una transacción, con triggers (después) y sin ellos ──
  const model = models.Product.schema(tenant)
  const writeRound = async (label: string): Promise<void> => {
    const offset = label === 'con triggers FTS5' ? 2_000_000 : 3_000_000
    const rows = Array.from({ length: WRITE_BATCH }, (_, i) => ({
      pId: uuid(offset + i), idStore: STORE, id: OWNER, pName: `${pick(BASES)} ${pick(BRANDS)} importado ${offset + i}`, pCode: `SKU-${offset + i}`,
      ProBarCode: `78${String(offset + i).padStart(11, '0')}`, ProPrice: 1000, pState: 1, poPriority: 1, stock: 1, manageStock: true, sTateLogistic: 1
    }))
    const ids = rows.map(r => r.pId)
    await db.query('PRAGMA wal_checkpoint(TRUNCATE)')
    const timed = async (op: string, fn: () => Promise<unknown>): Promise<void> => {
      const c0 = process.cpuUsage()
      const s = process.hrtime.bigint()
      await fn()
      const ms = Number(process.hrtime.bigint() - s) / 1e6
      const c = process.cpuUsage(c0)
      report({ products: PRODUCTS, phase: 'escritura', scenario: `${op} ×${WRITE_BATCH} (${label})`, ms: round(ms), usPerRow: round((ms * 1000) / WRITE_BATCH, 1), cpuMs: round((c.user + c.system) / 1000), walMB: round(fileSize(`${dbFile}-wal`) / 1048576, 2) })
    }
    await timed('alta masiva (bulkCreate)', () => db.transaction(transaction => model.bulkCreate(rows, { transaction })))
    await timed('renombrar', () => db.transaction(transaction => model.update({ pName: literal('"pName" || \' v2\'') }, { where: { pId: ids }, transaction })))
    await timed('cambiar stock', () => db.transaction(transaction => model.update({ stock: literal('"stock" + 1') }, { where: { pId: ids }, transaction })))
    await timed('baja (DELETE)', () => db.transaction(transaction => model.destroy({ where: { pId: ids }, transaction })))
  }
  await writeRound('con triggers FTS5')
  await migration.down(qi, tenant)
  await writeRound('sin la migración: ni FTS5 ni índice createdAt')
  await migration.up(qi, tenant)

  const { checkProductSearchIndex } = require('../../src/modules/products/infrastructure/db/sequelize/product-search-index')
  const i0 = Date.now()
  const integrity = await checkProductSearchIndex(db, tenant)
  report({ products: PRODUCTS, phase: 'integridad', scenario: 'integrity-check rank=1', ms: Date.now() - i0, ok: integrity.ok })

  const out = path.join(process.env.BENCH_OUT ?? os.tmpdir(), `product-catalog-search-${PRODUCTS}.json`)
  fs.writeFileSync(out, JSON.stringify({ sqlite: ((await db.query('SELECT sqlite_version() AS v', { type: 'SELECT' as never })) as Array<{ v: string }>)[0].v, node: process.version, platform: `${process.platform}-${process.arch}`, results }, null, 2))
  await sandbox.teardown()
}

main().catch(async error => {
  console.error(error)
  await sandbox.teardown().catch(() => undefined)
  process.exit(1)
})
