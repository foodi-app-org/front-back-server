/* eslint-disable no-console */
/**
 * Arnés de benchmark sobre una base creada con generate.js.
 *
 * Uso (desde front-back-server; mismos --sales/--products que al generar):
 *   node scripts/bench/run.js --db <archivo> --sales N --products P --phase <v0|v1|fts|write> [--out resultados.jsonl]
 *        [--iters 300] [--cache -2000] [--sync NORMAL|FULL] [--rounds-only]
 *
 * Fases:
 *   v0     consultas críticas con el esquema tal como lo dejan las migraciones actuales
 *   v1     aplica scripts/bench/indexes.sql (midiendo cada CREATE INDEX) + ANALYZE y repite las consultas
 *   fts    crea un índice FTS5 de contenido externo sobre el catálogo y mide la búsqueda
 *   ablate con los índices de V1 creados, quita uno cada vez y mide la venta: costo marginal de cada índice en escritura
 *   ckpt   p95 de la venta según la estrategia de checkpoint del WAL, y costo de PRAGMA optimize
 *   write  registra ventas de ~15 líneas (≈130 filas) con conexión reutilizada y con conexión nueva
 *
 * Cada medición guarda p50/p95/p99, filas devueltas y el EXPLAIN QUERY PLAN.
 * «frío» = conexión nueva por consulta (caché de páginas de SQLite vacía; la del sistema operativo no se controla).
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const path = require('path')
const os = require('os')
const gen = require('./generate.js')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const PHASE = arg('phase', 'v0'); const OUT = arg('out')
const ITERS = Number(arg('iters', 300)); const CACHE = Number(arg('cache', -2000)); const SYNC = arg('sync', 'NORMAL')
const { T, SALES, PRODUCTS, TENANT } = gen
const PRAGMAS = `PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA synchronous=${SYNC}; PRAGMA cache_size=${CACHE}; PRAGMA foreign_keys=ON;`

const open = () => new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const close = db => new Promise(res => db.close(res))
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100
let rnd = 20261207
const rand = n => { rnd = (rnd * 1103515245 + 12345) % 2147483648; return rnd % n }

const results = []
function report (name, times, extra = {}) {
  const r = { phase: PHASE, name, n: times.length, p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)), ...extra }
  results.push(r)
  console.log(`${PHASE} | ${name} | n=${r.n} p50=${r.p50} p95=${r.p95} p99=${r.p99} ms${extra.rows != null ? ` | filas=${extra.rows}` : ''}${extra.plan ? ` | ${extra.plan}` : ''}`)
}
const planOf = async (db, sql, params) => (await all(db, 'EXPLAIN QUERY PLAN ' + sql, params)).map(r => r.detail).join(' ; ')

/** Mide una consulta: `params(i)` da los parámetros de cada iteración. `budgetMs` corta las consultas de segundos. */
async function bench (db, name, sql, params, { iters = ITERS, budgetMs = 20000, cold = false } = {}) {
  const plan = await planOf(db, sql, params(0))
  const times = []; let rows = 0; const start = now()
  for (let i = 0; i < iters && now() - start < budgetMs; i++) {
    const p = params(i)
    if (cold) {
      const t0 = now(); const c = await open(); await exec(c, PRAGMAS); rows = (await all(c, sql, p)).length; times.push(now() - t0); await close(c)
    } else {
      const t0 = now(); rows = (await all(db, sql, p)).length; times.push(now() - t0)
    }
  }
  report(name + (cold ? ' (frío)' : ''), times, { rows, plan })
}

// --- consultas (equivalentes a las del backend) -----------------------------------------------------
const Q = {
  header: `SELECT * FROM ${T('orders_statuses')} WHERE "pCodeRef" = ?`,
  // shopping/.../sequelize.controller.repository.ts getAllByRefCode: un único SELECT con LEFT JOIN anidados
  lines: `SELECT c.*, p.*, e.*, o.*, s.* FROM ${T('shopping_carts')} c
    INNER JOIN ${T('product_models_sold')} p ON c."pId" = p."pId"
    LEFT JOIN ${T('products_extras_sold')} e ON p."pId" = e."pId"
    LEFT JOIN ${T('products_optional_extras_sold')} o ON p."pId" = o."pId" AND o."pCodeRef" = ?2
    LEFT JOIN ${T('products_sub_optional_extras_sold')} s ON o."opExPid" = s."opExPid" AND s."pCodeRef" = ?2
    WHERE c."shoppingCartRefCode" = ?1`,
  taxLines: `SELECT * FROM ${T('sale_tax_lines')} WHERE "saleId" = ? ORDER BY "taxCode", "rate", "taxKind"`,
  // status_order/.../sequelize.controller.repository.ts getAllByStatusType (sin LIMIT)
  list: `SELECT ost."name" AS "status", os."stPId", os."pCodeRef", os."idStore",
      COALESCE(NULLIF(os."totalProductsPrice", 0), (SELECT SUM(sc."priceProduct" * COALESCE(sc."cantProducts", 1)) FROM ${T('shopping_carts')} sc WHERE sc."shoppingCartRefCode" = os."shoppingCartRefCode"), 0) AS "totalProductsPrice",
      COALESCE(os."netTotal", NULLIF(os."totalProductsPrice", 0), 0) AS "netTotal", os."createdAt"
    FROM ${T('orders_statuses')} os LEFT JOIN ${T('order_status_types')} ost ON ost."idStatus" = COALESCE(os."boardStatusId", os."idStatus")
    WHERE os."idStore" = ?1 AND os."createdAt" >= ?2 AND os."createdAt" <= ?3 ORDER BY ost."priority" ASC, os."createdAt" DESC`,
  // generic.service.ts: LIKE '%x%' sobre pName y pId + COUNT (findAndCountAll)
  searchContains: `SELECT * FROM ${T('product_models')} WHERE "pState" > 0 AND ("pName" LIKE ?1 OR "pId" LIKE ?1) ORDER BY "createdAt" DESC LIMIT 100 OFFSET 0`,
  searchCount: `SELECT count(*) FROM ${T('product_models')} WHERE "pState" > 0 AND ("pName" LIKE ?1 OR "pId" LIKE ?1)`,
  searchPrefix: `SELECT * FROM ${T('product_models')} WHERE "pState" = 1 AND "pName" >= ?1 AND "pName" < ?2 ORDER BY "pName" LIMIT 50`,
  barcode: `SELECT * FROM ${T('product_models')} WHERE "ProBarCode" = ?`,
  code: `SELECT * FROM ${T('product_models')} WHERE "pCode" = ?`,
  extras: `SELECT * FROM ${T('products_extras')} WHERE "pId" = ?`,
  optionals: `SELECT o.*, s.* FROM ${T('products_optional_extras')} o LEFT JOIN ${T('products_sub_optional_extras')} s ON s."opExPid" = o."opExPid" WHERE o."pId" = ?`,
  kardex: `SELECT * FROM ${T('stock_history')} WHERE "pId" = ? ORDER BY "createdAt" DESC LIMIT 50`,
  bySource: `SELECT * FROM ${T('stock_history')} WHERE "sourceDocType" = 'SALE' AND "sourceDocId" = ?`,
  // reports/application/data/report-data.service.ts
  reportSum: `SELECT count(*) n, sum(o."netTotal") net, sum(o."taxIncludedTotal") tax FROM ${T('orders_statuses')} o
    INNER JOIN ${T('order_status_types')} t ON o."idStatus" = t."idStatus" WHERE t."state" = 4 AND o."createdAt" >= ?1 AND o."createdAt" < ?2`,
  reportKardex: `SELECT count(*) n, sum(h."delta") d FROM ${T('stock_history')} h WHERE h."createdAt" >= ?1 AND h."createdAt" < ?2`
}

async function sample (db) {
  // referencias reales repartidas por toda la base (por rowid, sin depender de índices)
  const max = (await all(db, `SELECT max(rowid) m FROM ${T('orders_statuses')}`))[0].m
  const rows = []
  for (let i = 0; i < 400; i++) rows.push((await all(db, `SELECT "stPId", "pCodeRef", "shoppingCartRefCode", "createdAt" FROM ${T('orders_statuses')} WHERE rowid = ?`, [1 + rand(max)]))[0])
  const products = []
  for (let i = 0; i < 400; i++) products.push((await all(db, `SELECT "pId", "pName", "pCode", "ProBarCode" FROM ${T('product_models')} WHERE rowid = ?`, [1 + rand(PRODUCTS)]))[0])
  return { sales: rows.filter(Boolean), products: products.filter(Boolean) }
}

async function queries (db) {
  const { sales, products } = await sample(db)
  const s = i => sales[i % sales.length]; const p = i => products[i % products.length]
  const day = i => { const d = s(i).createdAt.slice(0, 10); return [`${d} 00:00:00.000 +00:00`, `${d} 23:59:59.999 +00:00`] }
  await bench(db, 'ticket: cabecera por pCodeRef', Q.header, i => [s(i).pCodeRef])
  await bench(db, 'ticket: líneas + complementos (JOIN)', Q.lines, i => [s(i).shoppingCartRefCode, s(i).pCodeRef])
  await bench(db, 'ticket: líneas + complementos (JOIN)', Q.lines, i => [s(i).shoppingCartRefCode, s(i).pCodeRef], { cold: true, iters: 60 })
  await bench(db, 'ticket: impuestos por venta', Q.taxLines, i => [s(i).stPId])
  await bench(db, 'listado de ventas de un día (sin LIMIT)', Q.list, i => [gen.STORE, ...day(i)], { iters: 60 })
  await bench(db, 'búsqueda de producto: contiene', Q.searchContains, i => [`%${p(i).pName.split(' ')[1]}%`], { iters: 100 })
  await bench(db, 'búsqueda de producto: COUNT', Q.searchCount, i => [`%${p(i).pName.split(' ')[1]}%`], { iters: 100 })
  await bench(db, 'búsqueda de producto: prefijo', Q.searchPrefix, i => { const w = p(i).pName.slice(0, 6); return [w, w + '￿'] }, { iters: 100 })
  await bench(db, 'producto por código de barras', Q.barcode, i => [p(i).ProBarCode])
  await bench(db, 'producto por referencia', Q.code, i => [p(i).pCode])
  await bench(db, 'extras del producto', Q.extras, i => [p(i).pId])
  await bench(db, 'opcionales y subopcionales del producto', Q.optionals, i => [p(i).pId])
  await bench(db, 'kardex del producto (50 últimos)', Q.kardex, i => [p(i).pId], { iters: 60 })
  await bench(db, 'kardex por documento de venta', Q.bySource, i => [s(i).pCodeRef], { iters: 60 })
  const d0 = s(0).createdAt.slice(0, 10); const y = d0.slice(0, 4)
  await bench(db, 'reporte diario', Q.reportSum, () => [`${d0} 00:00:00.000 +00:00`, `${d0} 23:59:59.999 +00:00`], { iters: 30 })
  await bench(db, 'reporte trimestral', Q.reportSum, () => [`${y}-04-01 05:00:00.000 +00:00`, `${y}-07-01 05:00:00.000 +00:00`], { iters: 10 })
  await bench(db, 'reporte anual', Q.reportSum, () => [`${y}-01-01 05:00:00.000 +00:00`, `${Number(y) + 1}-01-01 05:00:00.000 +00:00`], { iters: 5 })
  await bench(db, 'kardex trimestral (suma)', Q.reportKardex, () => [`${y}-04-01 05:00:00.000 +00:00`, `${y}-07-01 05:00:00.000 +00:00`], { iters: 5 })
}

async function applyIndexes (db) {
  const statements = fs.readFileSync(path.join(__dirname, 'indexes.sql'), 'utf8').split('\n').filter(l => l.startsWith('CREATE')).map(l => l.replaceAll('__T__', TENANT))
  const before = fs.statSync(DB).size
  for (const sql of statements) {
    const t0 = now(); await exec(db, sql)
    report(`crear ${/"(bx_[a-z_]+)"/.exec(sql)[1]}`, [now() - t0])
  }
  const t0 = now(); await exec(db, 'ANALYZE;'); report('ANALYZE', [now() - t0])
  await exec(db, 'PRAGMA wal_checkpoint(TRUNCATE);')
  report('tamaño añadido por índices (MB)', [(fs.statSync(DB).size - before) / 1048576])
}

async function fts (db) {
  const table = T('product_fts')
  for (const [label, tokenizer] of [['unicode61 + prefijos', "tokenize='unicode61 remove_diacritics 2', prefix='2 3 4'"], ['trigram', "tokenize='trigram'"]]) {
    await exec(db, `DROP TABLE IF EXISTS ${table};`)
    const before = fs.statSync(DB).size
    const t0 = now()
    await exec(db, `CREATE VIRTUAL TABLE ${table} USING fts5("pName", "pCode", "ProBarCode", content='${TENANT}.product_models', content_rowid='rowid', ${tokenizer});
      INSERT INTO ${table}(${table.replaceAll('"', '').includes('.') ? '"' + TENANT + '.product_fts"' : 'product_fts'}) VALUES ('rebuild');`)
    report(`fts5 ${label}: construir`, [now() - t0])
    await exec(db, 'PRAGMA wal_checkpoint(TRUNCATE);')
    report(`fts5 ${label}: tamaño (MB)`, [(fs.statSync(DB).size - before) / 1048576])
    const { products } = await sample(db)
    const word = i => products[i % products.length].pName.split(' ')
    const sql = `SELECT p.* FROM ${table} f JOIN ${T('product_models')} p ON p.rowid = f.rowid WHERE ${table} MATCH ? ORDER BY rank LIMIT 50`
    if (tokenizer.includes('trigram')) {
      await bench(db, `fts5 ${label}: contiene (subcadena de 4)`, sql, i => [`"${word(i)[0].slice(1, 5)}"`], { iters: 200 })
      await bench(db, `fts5 ${label}: número de referencia`, sql, i => [`"${word(i)[3]}"`], { iters: 200 })
    } else {
      await bench(db, `fts5 ${label}: prefijo de palabra`, sql, i => [`${word(i)[0].slice(0, 3)}*`], { iters: 200 })
      await bench(db, `fts5 ${label}: dos términos`, sql, i => [`${word(i)[0].slice(0, 4)}* ${word(i)[1]}`], { iters: 200 })
      await bench(db, `fts5 ${label}: código de barras`, sql, i => [`"${products[i % products.length].ProBarCode}"`], { iters: 200 })
    }
  }
  await exec(db, `DROP TABLE IF EXISTS ${table};`)
}

async function write (db) {
  const base = (await all(db, `SELECT count(*) c FROM ${T('orders_statuses')}`))[0].c
  let next = Math.max(base, SALES) + 1
  for (const sync of ['NORMAL', 'FULL']) {
    await exec(db, `PRAGMA synchronous=${sync};`)
    const reused = []
    for (let i = 0; i < ITERS; i++) { const sql = gen.batchSql(next, next); next++; const t0 = now(); await exec(db, sql); reused.push(now() - t0) }
    report(`venta completa, conexión reutilizada, synchronous=${sync}`, reused)
    const fresh = []
    for (let i = 0; i < Math.min(ITERS, 100); i++) {
      const sql = gen.batchSql(next, next); next++
      const t0 = now(); const c = await open(); await exec(c, PRAGMAS.replace(`synchronous=${SYNC}`, `synchronous=${sync}`) + sql); await close(c); fresh.push(now() - t0)
    }
    report(`venta completa, conexión nueva, synchronous=${sync}`, fresh)
  }
}

async function ablate (db) {
  // A/B alternado (con índices / sin ellos) con calentamiento, para separar el costo de los índices de la deriva de caché
  const statements = fs.readFileSync(path.join(__dirname, 'indexes.sql'), 'utf8').split('\n').filter(l => l.startsWith('CREATE')).map(l => l.replaceAll('__T__', TENANT))
  const hot = statements.filter(sql => /carts|sold|kardex/.test(sql)) // índices sobre tablas que la venta escribe
  const nameOf = sql => /"(bx_[a-z_]+)"/.exec(sql)[1]
  let next = (await all(db, `SELECT count(*) c FROM ${T('orders_statuses')}`))[0].c + SALES + 1
  const sale = async () => { const sql = gen.batchSql(next, next); next++; const t0 = now(); await exec(db, sql); return now() - t0 }
  const measure = async label => { for (let i = 0; i < 40; i++) await sale(); const times = []; for (let i = 0; i < ITERS; i++) times.push(await sale()); report(label, times) }
  const dropAll = async () => exec(db, hot.map(sql => `DROP INDEX IF EXISTS "${nameOf(sql)}";`).join(''))
  for (let round = 1; round <= 2; round++) {
    await exec(db, hot.join('')); await measure(`ronda ${round}: venta con los ${hot.length} índices nuevos`)
    await dropAll(); await measure(`ronda ${round}: venta sin índices nuevos`)
  }
  if (!process.argv.includes('--rounds-only')) {
    for (const sql of hot) { await exec(db, sql); await measure(`solo ${nameOf(sql)}`); await exec(db, `DROP INDEX "${nameOf(sql)}";`) }
  }
  await exec(db, statements.join(''))
}

async function checkpoints (db) {
  // p95 de la venta según cuándo se hace el checkpoint del WAL (con synchronous=FULL, como la aplicación)
  let next = (await all(db, `SELECT count(*) c FROM ${T('orders_statuses')}`))[0].c + SALES + 1
  const sale = async () => { const sql = gen.batchSql(next, next); next++; const t0 = now(); await exec(db, sql); return now() - t0 }
  const walMb = () => { try { return fs.statSync(DB + '-wal').size / 1048576 } catch { return 0 } }
  const variants = [
    ['autocheckpoint 1000 páginas (actual)', 1000, 0],
    ['autocheckpoint 4000 páginas', 4000, 0],
    ['autocheckpoint 16000 páginas', 16000, 0],
    ['autocheckpoint 4000 + PASSIVE en segundo plano cada 1 s', 4000, 1000],
    ['autocheckpoint 16000 + PASSIVE en segundo plano cada 1 s', 16000, 1000],
    ['sin autocheckpoint + PASSIVE en segundo plano cada 1 s', 0, 1000]
  ]
  // --paced: una venta cada 300 ms (ritmo de caja con cola) y solo las variantes que conservan la red de seguridad
  const paced = process.argv.includes('--paced')
  const pause = paced ? 300 : 20
  const chosen = paced
    ? [['ritmo 300 ms: autocheckpoint 1000 (actual)', 1000, 0], ['ritmo 300 ms: autocheckpoint 1000 + PASSIVE cada 1 s', 1000, 1000], ['ritmo 300 ms: autocheckpoint 4000 + PASSIVE cada 1 s', 4000, 1000]]
    : variants
  for (const [label, pages, backgroundMs] of chosen) {
    await exec(db, `PRAGMA synchronous=FULL; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=${pages};`)
    let side = null; let timer = null; let busy = false; let passes = 0
    if (backgroundMs) {
      side = await open(); await exec(side, 'PRAGMA busy_timeout=250;')
      timer = setInterval(() => { if (busy) return; busy = true; side.exec('PRAGMA wal_checkpoint(PASSIVE);', () => { busy = false; passes++ }) }, backgroundMs)
    }
    for (let i = 0; i < 30; i++) await sale()
    const times = []; let maxWal = 0
    for (let i = 0; i < ITERS; i++) {
      times.push(await sale()); maxWal = Math.max(maxWal, walMb())
      await new Promise(resolve => setTimeout(resolve, pause)) // una caja no vende sin pausa: deja respirar al segundo plano
    }
    if (timer) { clearInterval(timer); while (busy) await new Promise(resolve => setTimeout(resolve, 5)); await close(side) }
    report(label, times, { walMaxMb: round(maxWal), passes })
    console.log(`     WAL máximo ${round(maxWal)} MB${backgroundMs ? `, ${passes} pasadas en segundo plano` : ''}`)
  }
  await exec(db, 'PRAGMA wal_autocheckpoint=1000; PRAGMA wal_checkpoint(TRUNCATE);')
  if (paced) return
  // PRAGMA optimize acotado
  for (const limit of [0, 400, 1000]) {
    for (let i = 0; i < 50; i++) await sale()
    const t0 = now(); await exec(db, `PRAGMA analysis_limit=${limit}; PRAGMA optimize;`)
    report(`PRAGMA optimize tras 50 ventas, analysis_limit=${limit}`, [now() - t0])
  }
  const t0 = now(); await exec(db, 'PRAGMA analysis_limit=400; ANALYZE;'); report('ANALYZE completo con analysis_limit=400', [now() - t0])
}

async function main () {
  const db = await open(); await exec(db, PRAGMAS)
  const meta = {
    phase: PHASE, node: process.version, sqlite: (await all(db, 'select sqlite_version() v'))[0].v, platform: `${process.platform}/${process.arch}`,
    cpu: os.cpus()[0].model, ramGb: Math.round(os.totalmem() / 1073741824), sales: (await all(db, `SELECT count(*) c FROM ${T('orders_statuses')}`))[0].c,
    products: PRODUCTS, dbMb: Math.round(fs.statSync(DB).size / 1048576), cache: CACHE, sync: SYNC, date: new Date().toISOString()
  }
  console.log(JSON.stringify(meta))
  if (PHASE === 'v0') await queries(db)
  if (PHASE === 'v1') { await applyIndexes(db); await queries(db) }
  if (PHASE === 'fts') await fts(db)
  if (PHASE === 'write') await write(db)
  if (PHASE === 'ablate') await ablate(db)
  if (PHASE === 'ckpt') await checkpoints(db)
  await close(db)
  if (OUT) fs.appendFileSync(OUT, JSON.stringify({ meta, results }) + '\n')
}
main().catch(e => { console.error(e); process.exit(1) })
