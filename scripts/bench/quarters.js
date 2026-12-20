/* eslint-disable no-console */
/**
 * Historial de ventas partido por trimestre (política QUARTER de producción) a gran escala.
 *
 *   node scripts/bench/quarters.js --db <archivo> --quarters 2026Q3:500000,2026Q4:500000 --products 100000 --phase generate
 *   node scripts/bench/quarters.js --db <archivo> --quarters 2026Q3:500000,2026Q4:500000 --products 100000 --phase flow [--out resultados.jsonl]
 *
 * generate: migraciones reales (registro de particiones y sale_index), activa QUARTER y crea cada trimestre con
 *   el enrutador de producción (plantillas, nombres e índices reales). Carga masiva con los índices secundarios
 *   retirados y recreados al final. Reanudable por trimestre. Mismas distribuciones que lean.js.
 * flow: integridad (conteos y sumas por trimestre y global), lecturas por las proyecciones y el lector de
 *   producción, escritura en el trimestre actual y cambio de trimestre (creación de tablas en la primera venta).
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
process.env.TS_NODE_TRANSPILE_ONLY = 'true'
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } })
process.env.TS_NODE_PROJECT = require('path').join(__dirname, '../../tsconfig.json')
require('tsconfig-paths').register({ baseUrl: require('path').join(__dirname, '../../src'), paths: require('tsconfig-paths').loadConfig(require('path').join(__dirname, '../..')).paths })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const os = require('os')
const { Sequelize } = require('sequelize')
const { salesSql, ddl, TENANT } = require('./lean')
const { partitionRegistry, partitionRouter } = require('../../src/modules/partitioning/main/partition-catalog')
const { SALE_HISTORY_GROUP } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.partitions')
const { saleHistoryViews, msOf } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.views')
const { SaleHistoryReader } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.reader')
const { partitionRange } = require('../../src/shared/domain/partitioning/partition-key')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const PHASE = arg('phase', 'flow'); const OUT = arg('out')
const BATCH = Number(arg('batch', 5000)); const ITERS = Number(arg('iters', 300))
const QUARTERS = String(arg('quarters', '2026Q3:500000,2026Q4:500000')).split(',').map(p => { const [key, n] = p.split(':'); return { key, n: Number(n) } })
if (!DB) { console.error('--db es obligatorio'); process.exit(1) }
const ID_STORE = TENANT.slice('tenant_'.length)

const open = () => new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = {}) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const named = params => Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [`:${k}`, v instanceof Date ? v.toISOString() : v]))
const port = db => ({
  dialect: 'sqlite',
  query: (sql, params) => all(db, sql, named(params)),
  exec: (sql, params) => new Promise((res, rej) => db.run(sql, named(params), e => e ? rej(e) : res())),
  table: name => `"${TENANT}.${name}"`
})
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100

/** Rango global de números de venta de cada trimestre y su expresión de instante. */
function layout () {
  let offset = 0
  return QUARTERS.map(q => {
    const { start, end } = partitionRange(q.key)
    const from = offset + 1; offset += q.n
    const span = end.getTime() - start.getTime()
    // Repartidas uniformemente dentro del trimestre (sin tocar el último milisegundo).
    return { ...q, from, to: offset, start, end, ms: `(${start.getTime()} + (i - ${from}) * ${Math.floor(span / q.n)})` }
  })
}

async function physical (sql, key) {
  const tables = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, partitionRange(key).start)
  if (tables.partitionKey !== key) throw new Error(`El enrutador devolvió ${tables.partitionKey} para ${key}`)
  return logical => String(tables[logical])
}

async function generate () {
  // 1. Esquema real del comercio (Sequelize solo para las migraciones).
  const seq = new Sequelize({ dialect: 'sqlite', storage: DB, logging: false })
  const qi = seq.getQueryInterface()
  await require('../../src/modules/partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry').up(qi, TENANT)
  await require('../../src/modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index').up(qi, TENANT)
  await seq.close()

  const db = await open(); const sql = port(db)
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA cache_size=-1048576; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;')
  const kardex = ddl()
  await exec(db, kardex.tables.filter(s => s.includes('stock_history')).map(s => s + ';').join(''))
  const plan = layout()
  const policy = await partitionRegistry.policy(sql, SALE_HISTORY_GROUP)
  if (policy.granularity === 'NONE') await partitionRegistry.activate(sql, SALE_HISTORY_GROUP, 'QUARTER', plan[0].start)
  const P = {}
  for (const q of plan) P[q.key] = await physical(sql, q.key)

  // 2. Índices secundarios fuera durante la carga (los de las plantillas, sale_index y kardex), recreados al final.
  const secondary = await all(db, `SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND tbl_name LIKE '${TENANT}.%'`)
  const kept = secondary
  fs.writeFileSync(`${DB}.indexes.json`, JSON.stringify(kept.length ? kept : JSON.parse(fs.existsSync(`${DB}.indexes.json`) ? fs.readFileSync(`${DB}.indexes.json`, 'utf8') : '[]')))
  for (const i of kept) await exec(db, `DROP INDEX "${i.name}"`)

  const t0 = now()
  console.log(`node ${process.version}; ${QUARTERS.map(q => `${q.key}:${q.n}`).join(' ')}`)
  for (const q of plan) {
    const done = (await all(db, `SELECT count(*) c FROM "${TENANT}.sale_index" WHERE "partitionKey" = :k`, { ':k': q.key }))[0].c
    for (let from = q.from + done; from <= q.to; from += BATCH) {
      const to = Math.min(q.to, from + BATCH - 1)
      await exec(db, salesSql(from, to, { P: l => `"${P[q.key](l).replace(/^"|"$/g, '')}"`, key: q.key, ms: q.ms }))
      if ((to - q.from + 1) % (BATCH * 20) === 0 || to === q.to) console.log(`  ${q.key}: ${to - q.from + 1}/${q.n} ventas, ${((now() - t0) / 1000).toFixed(0)} s`)
    }
  }
  const indexes = JSON.parse(fs.readFileSync(`${DB}.indexes.json`, 'utf8'))
  for (const i of indexes) { const t = now(); await exec(db, i.sql.replace(/^CREATE INDEX /i, 'CREATE INDEX IF NOT EXISTS ')); console.log(`  índice ${i.name.slice(-40)}: ${((now() - t) / 1000).toFixed(0)} s`) }
  await exec(db, 'PRAGMA analysis_limit=400; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);')
  console.log(JSON.stringify({ sizeMb: Math.round(fs.statSync(DB).size / 1048576), seconds: Math.round((now() - t0) / 1000) }))
  db.close()
}

async function flow () {
  const db = await open(); const sql = port(db)
  await exec(db, 'PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA cache_size=-2000; PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=4000;')
  const results = []; const checks = {}
  const report = (name, times) => {
    const r = { phase: 'quarters-flow', name, n: times.length, p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)) }
    results.push(r); console.log(`flow | ${name} | n=${r.n} p50=${r.p50} p95=${r.p95} p99=${r.p99} ms`)
  }
  const time = async (name, n, fn) => { const ts = []; for (let i = 0; i < n; i++) { const t = now(); await fn(i); ts.push(now() - t) } report(name, ts) }

  // 1. Integridad: cada trimestre en su tabla, sale_index y particiones cuadran, total global = suma de trimestres.
  const registry = await all(db, `SELECT "partitionKey","physicalName","rangeStartUtc","rangeEndUtc","state" FROM "${TENANT}.partition_registry" WHERE "logicalTable"='sale' ORDER BY "partitionKey"`)
  checks.registry = registry
  const per = {}
  for (const r of registry) {
    const [h] = await all(db, `SELECT count(*) n, printf('%.2f', sum("netTotal")) net, min("createdAtMs") a, max("createdAtMs") b FROM "${TENANT}.${r.physicalName}"`)
    const [x] = await all(db, `SELECT count(*) n, printf('%.2f', sum("netTotal")) net FROM "${TENANT}.sale_index" WHERE "partitionKey" = :k`, { ':k': r.partitionKey })
    const outside = h.n && ((r.rangeStartUtc && h.a < Date.parse(r.rangeStartUtc)) || (r.rangeEndUtc && h.b >= Date.parse(r.rangeEndUtc)))
    per[r.partitionKey] = { ventas: h.n, neto: h.net, indice: x.n, netoIndice: x.net, fueraDeRango: Boolean(outside) }
    if (h.n !== x.n || (h.n && h.net !== x.net) || outside) throw new Error(`Trimestre ${r.partitionKey} no cuadra: ${JSON.stringify(per[r.partitionKey])}`)
  }
  checks.trimestres = per
  const views = await saleHistoryViews(sql, ID_STORE)
  const [g] = await all(db, `SELECT count(*) n, printf('%.2f', sum("netTotal")) net FROM ${views.orders} o`)
  const sumParts = Object.values(per).reduce((a, p) => a + Number(p.neto ?? 0), 0).toFixed(2)
  checks.global = { ventas: g.n, neto: g.net, sumaDeTrimestres: sumParts }
  if (g.net !== sumParts) throw new Error(`Total global ${g.net} ≠ suma de trimestres ${sumParts}`)
  console.log(JSON.stringify(checks))

  // 2. Lecturas por las proyecciones y el lector de producción.
  const plan = layout()
  await time('total global de ventas (todos los trimestres, proyección)', 5, () => all(db, `SELECT count(*), sum("netTotal") FROM ${views.orders} o`))
  const range = async (from, to) => all(db, `SELECT count(*) n, sum(o."netTotal") s FROM ${views.orders} o WHERE o."createdAtMs" >= ${msOf(':a')} AND o."createdAtMs" < ${msOf(':b')}`, { ':a': from.toISOString(), ':b': to.toISOString() })
  for (const q of plan) await time(`total del trimestre ${q.key} por rango (msOf)`, 5, () => range(q.start, q.end))
  const last = plan[plan.length - 1]
  const day = new Date(last.start.getTime() + 40 * 86400000)
  await time('total de un día por rango (msOf)', 30, () => range(day, new Date(day.getTime() + 86400000)))
  await time(`ventas por día del trimestre ${last.key} (GROUP BY día)`, 3, () => all(db,
    `SELECT o."createdAtMs" / 86400000 d, count(*), sum(o."netTotal") FROM ${views.orders} o WHERE o."createdAtMs" >= ${msOf(':a')} AND o."createdAtMs" < ${msOf(':b')} GROUP BY d`,
    { ':a': last.start.toISOString(), ':b': last.end.toISOString() }))
  checks.planRango = (await all(db, `EXPLAIN QUERY PLAN SELECT count(*) FROM ${views.orders} o WHERE o."createdAtMs" >= 1 AND o."createdAtMs" < 2`)).map(r => r.detail).filter(d => /SCAN|SEARCH/.test(d))
  const refs = (await all(db, `SELECT "pCodeRef" FROM "${TENANT}.sale_index" WHERE "saleNo" % 3331 = 7 LIMIT ${ITERS}`)).map(r => r.pCodeRef)
  const reader = new SaleHistoryReader(ID_STORE)
  await time('ticket: cabecera + líneas por referencia (cualquier trimestre)', refs.length, async i => {
    const location = await reader.locate(sql, { pCodeRef: refs[i] }); await reader.header(sql, { pCodeRef: refs[i] }); await reader.lines(sql, location)
  })
  await time('listado: 50 ventas más recientes (sale_index)', 50, () => all(db, `SELECT "saleId","pCodeRef","netTotal" FROM "${TENANT}.sale_index" ORDER BY "createdAtMs" DESC LIMIT 50`))

  // 3. Escritura en el trimestre actual (enrutador + venta completa), NORMAL y FULL.
  let next = (await all(db, `SELECT max("saleNo") m FROM "${TENANT}.sale_index"`))[0].m + 1
  const writeAt = async (instant, sync) => {
    const tables = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, instant)
    const n = next++
    await exec(db, salesSql(n, n, { P: l => String(tables[l]), key: tables.partitionKey, ms: String(instant.getTime()) }))
    return tables.partitionKey
  }
  const inCurrent = new Date(last.end.getTime() - 3600000)
  for (const sync of ['NORMAL', 'FULL']) {
    await exec(db, `PRAGMA synchronous=${sync};`)
    for (let i = 0; i < 30; i++) await writeAt(inCurrent, sync)
    await time(`venta completa en ${last.key} (enrutador + escritura), synchronous=${sync}`, ITERS, () => writeAt(inCurrent, sync))
  }

  // 4. Cambio de trimestre: la primera venta del siguiente crea sus 7 tablas.
  const nextQuarter = last.end
  const t = now(); const key = await writeAt(new Date(nextQuarter.getTime() + 60000), 'FULL'); const first = now() - t
  report(`primera venta de ${key} (crea las 7 tablas del trimestre)`, [first])
  await time(`ventas siguientes en ${key}`, 100, () => writeAt(new Date(nextQuarter.getTime() + 120000), 'FULL'))
  checks.nuevoTrimestre = (await all(db, `SELECT "logicalTable","physicalName" FROM "${TENANT}.partition_registry" WHERE "partitionKey" = :k ORDER BY 1`, { ':k': key })).map(r => r.physicalName)
  const fk = await all(db, 'PRAGMA foreign_key_check')
  checks.fkViolations = fk.length
  console.log(JSON.stringify({ nuevoTrimestre: checks.nuevoTrimestre, planRango: checks.planRango, fk: fk.length }))

  const meta = { phase: 'quarters-flow', node: process.version, sqlite: (await all(db, 'select sqlite_version() v'))[0].v, platform: `${process.platform}/${process.arch}`,
    cpu: os.cpus()[0].model, ramGb: Math.round(os.totalmem() / 1073741824), quarters: QUARTERS, dbMb: Math.round(fs.statSync(DB).size / 1048576), date: new Date().toISOString() }
  db.close()
  if (OUT) fs.appendFileSync(OUT, JSON.stringify({ meta, checks, results }) + '\n')
}

;(PHASE === 'generate' ? generate() : flow()).catch(e => { console.error(e); process.exit(1) })
