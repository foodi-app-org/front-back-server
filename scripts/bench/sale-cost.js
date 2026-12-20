/* eslint-disable no-console */
/**
 * Costo congelado de ventas (sale_cost_line, plantilla v4) y su resumen por franja, a escala.
 *
 *   node scripts/bench/sale-cost.js --db <archivo> --sales 100000 [--lines 3] [--units 5000] [--categories 40]
 *        [--year 2026] [--writes 1500] [--returns 0.03] [--reconcile 1] [--out resultados.jsonl]
 *
 * Con el registro de particiones, el enrutador y las plantillas reales de producción:
 *   1. carga masiva trimestral (índices y disparadores retirados y recreados al final, como quarters.js);
 *      `--sales` ventas repartidas uniformemente en 4 trimestres, `--lines` líneas por venta, devoluciones
 *      (`--returns`) guardadas en el trimestre de su venta y reconocidas 30–120 días después;
 *   2. escritura de una venta con costo (cabecera + sale_index + líneas de costo, una transacción) frente a la
 *      misma venta sin costo: p50/p95/p99;
 *   3. lectura de un año por franja, unidad y categoría SIN resumen (en vivo) y CON resumen;
 *   4. reconstrucción del resumen por lotes (tiempo y RSS máximo);
 *   5. tamaño de la base y del WAL; EXPLAIN QUERY PLAN de las consultas por rango.
 * Para varios millones: `--sales 5000000` (necesita ~1,1 GB por millón de ventas con 3 líneas; no se ejecuta por defecto).
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
process.env.TS_NODE_TRANSPILE_ONLY = 'true'
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } })
process.env.TS_NODE_PROJECT = require('path').join(__dirname, '../../tsconfig.json')
require('tsconfig-paths').register({ baseUrl: require('path').join(__dirname, '../../src'), paths: require('tsconfig-paths').loadConfig(require('path').join(__dirname, '../..')).paths })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const { Sequelize } = require('sequelize')
// El catálogo primero: cargar `lean`/las plantillas antes deja el ciclo sale-history.partitions → views → catálogo con el grupo sin definir.
const { partitionRegistry, partitionRouter } = require('../../src/modules/partitioning/main/partition-catalog')
const { TENANT } = require('./lean')
const { SALE_HISTORY_GROUP } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.partitions')
const { partitionRange } = require('../../src/shared/domain/partitioning/partition-key')
const rollup = require('../../src/modules/inventory_valuation/infrastructure/persistence/sale-cost-rollup')
const writer = require('../../src/modules/inventory_valuation/infrastructure/persistence/sale-cost-line.writer')
const { saleCostLineTable } = require('../../src/modules/inventory_valuation/infrastructure/persistence/sale-cost-line.partition')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const OUT = arg('out')
const SALES = Number(arg('sales', 100000)); const LINES = Number(arg('lines', 3)); const UNITS = Number(arg('units', 5000))
const CATEGORIES = Number(arg('categories', 40)); const YEAR = Number(arg('year', 2026)); const WRITES = Number(arg('writes', 1500))
const RETURNS = Number(arg('returns', 0.03)); const RECONCILE = arg('reconcile', '0') === '1'
if (!DB) { console.error('--db es obligatorio'); process.exit(1) }

const open = () => new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = {}) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const named = params => Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [`:${k}`, v instanceof Date ? v.toISOString() : v]))
const port = db => ({
  dialect: 'sqlite',
  query: (sql, params) => all(db, sql, named(params)),
  exec: (sql, params) => new Promise((resolve, reject) => db.run(sql, named(params), e => e ? reject(e) : resolve())),
  table: name => `"${TENANT}.${name}"`
})
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100
const mb = file => fs.existsSync(file) ? round(fs.statSync(file).size / 1048576) : 0
const results = []
const report = (name, times, extra = {}) => {
  const r = { phase: 'sale-cost', name, n: times.length, p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)), ...extra }
  results.push(r); console.log(`${name} | n=${r.n} p50=${r.p50} p95=${r.p95} p99=${r.p99} ms`)
}
let peakRss = 0
const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 200)

const QUARTER_KEYS = [1, 2, 3, 4].map(q => `${YEAR}Q${q}`)

async function main () {
  const seq = new Sequelize({ dialect: 'sqlite', storage: DB, logging: false })
  const qi = seq.getQueryInterface()
  await require('../../src/modules/partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry').up(qi, TENANT)
  await require('../../src/modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index').up(qi, TENANT)
  await seq.close()
  const db = await open(); const sql = port(db)
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA cache_size=-1048576; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;')
  const first = partitionRange(QUARTER_KEYS[0])
  if ((await partitionRegistry.policy(sql, SALE_HISTORY_GROUP)).granularity === 'NONE') await partitionRegistry.activate(sql, SALE_HISTORY_GROUP, 'QUARTER', first.start)
  await rollup.installSaleCostRollup(sql)

  // 1. Carga masiva.
  const tables = {}
  for (const key of QUARTER_KEYS) tables[key] = String((await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, partitionRange(key).start))['sale_cost_line'])
  const objects = await all(db, `SELECT "type", "name", "tbl_name" FROM sqlite_master WHERE "tbl_name" LIKE '${TENANT}.sale_cost_line%' AND "type" IN ('index','trigger') AND "sql" IS NOT NULL`)
  for (const o of objects) await exec(db, `DROP ${o.type.toUpperCase()} IF EXISTS "${o.name}"`)
  const perQuarter = Math.ceil(SALES / 4)
  const loadStart = now()
  for (const [index, key] of QUARTER_KEYS.entries()) {
    const { start, end } = partitionRange(key)
    const step = Math.max(1, Math.floor((end.getTime() - start.getTime()) / perQuarter))
    const n = Math.min(perQuarter, SALES - index * perQuarter)
    if (n <= 0) continue
    const base = index * perQuarter
    // Una venta = `LINES` filas SALE; una fracción de ventas tiene además una devolución reconocida 30–120 días después.
    await exec(db, `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n}), l(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM l WHERE j < ${LINES - 1})
      INSERT INTO ${tables[key]} ("saleId","saleRef","kind","docRef","unitType","unitId","sourceUnitId","categoryId","qty","costMinor","costSource","createdAtMs","recognizedAtMs")
      SELECT 's' || (${base} + s.i), 'R' || (${base} + s.i), 'SALE', NULL, 'PRODUCT', 'u' || (((${base} + s.i) * 7 + l.j * 131) % ${UNITS}), NULL,
        CASE WHEN ((${base} + s.i) * 7 + l.j * 131) % ${UNITS} % 10 = 0 THEN NULL ELSE 'c' || ((((${base} + s.i) * 7 + l.j * 131) % ${UNITS}) % ${CATEGORIES}) END,
        1 + (s.i + l.j) % 4, CASE WHEN (s.i + l.j) % 10 = 0 THEN NULL ELSE 100 + ((s.i * 13 + l.j * 29) % 900) END, CASE WHEN (s.i + l.j) % 10 = 0 THEN 'UNKNOWN' ELSE 'VALUED' END,
        ${start.getTime()} + (s.i - 1) * ${step}, ${start.getTime()} + (s.i - 1) * ${step}
      FROM s, l;
      WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n})
      INSERT INTO ${tables[key]} ("saleId","saleRef","kind","docRef","unitType","unitId","sourceUnitId","categoryId","qty","costMinor","costSource","createdAtMs","recognizedAtMs")
      SELECT 's' || (${base} + s.i), 'R' || (${base} + s.i), 'RETURN', 'd' || (${base} + s.i), 'PRODUCT', 'u' || (((${base} + s.i) * 7) % ${UNITS}), NULL,
        'c' || ((((${base} + s.i) * 7) % ${UNITS}) % ${CATEGORIES}), 1, 100 + ((s.i * 13) % 900), 'VALUED',
        ${start.getTime()} + (s.i - 1) * ${step} + (30 + s.i % 90) * 86400000, ${start.getTime()} + (s.i - 1) * ${step} + (30 + s.i % 90) * 86400000
      FROM s WHERE s.i % ${Math.max(1, Math.round(1 / Math.max(RETURNS, 0.0001)))} = 0`)
    console.log(`  ${key}: ${n} ventas cargadas, ${((now() - loadStart) / 1000).toFixed(0)} s`)
  }
  // Índices y disparadores de la plantilla de producción, recreados al final (carga masiva).
  const indexStart = now()
  for (const key of QUARTER_KEYS) {
    const names = partitionRouter.names(sql, { name: SALE_HISTORY_GROUP, templateVersion: 4, tables: [] }, 'sale_cost_line', key)
    for (const statement of saleCostLineTable.create(names)) await exec(db, statement)
  }
  const loadSeconds = round((now() - loadStart) / 1000)
  console.log(`índices+disparadores: ${round((now() - indexStart) / 1000)} s; carga total ${loadSeconds} s`)
  await exec(db, 'PRAGMA analysis_limit=400; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);')
  const [{ n: costRows }] = await all(db, QUARTER_KEYS.map(k => `SELECT count(*) n FROM ${tables[k]}`).join(' UNION ALL ').replace(/^/, 'SELECT SUM(n) n FROM (') + ')')
  const sizes = { afterLoadMb: mb(DB), walMb: mb(`${DB}-wal`) }

  // 2. Escritura de una venta con y sin costo (WAL, synchronous=NORMAL; una transacción por venta).
  await exec(db, 'PRAGMA synchronous=NORMAL; PRAGMA cache_size=-2000; PRAGMA wal_autocheckpoint=4000; PRAGMA foreign_keys=ON;')
  const writeAt = partitionRange(QUARTER_KEYS[3]).start.getTime() + 40 * 86400000
  const writeSale = async (i, withCost) => {
    const at = writeAt + i * 1500
    const saleId = `w${withCost ? 'c' : 'n'}${i}`
    await exec(db, 'BEGIN IMMEDIATE')
    try {
      const t = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, new Date(at))
      await sql.exec(`INSERT INTO ${t.sale} ("saleId","pCodeRef","shoppingCartRefCode","createdAtMs","totalProductsPrice") VALUES (:id,:ref,:cart,:at,0)`, { id: saleId, ref: `P${saleId}`, cart: `c${saleId}`, at })
      const [{ saleNo }] = await sql.query(`SELECT "saleNo" FROM ${t.sale} WHERE "saleId" = :id`, { id: saleId })
      await sql.exec(`INSERT INTO ${sql.table('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","idStatus","pSState","updatedAtMs") VALUES (:id,:ref,:k,:no,:at,'done','1',:at)`,
        { id: saleId, ref: `P${saleId}`, k: t.partitionKey, no: saleNo, at })
      if (withCost) {
        // Lo que hace PartitionedSaleCostStore.settle: ubicar la venta en sale_index, tabla de su partición, insertar las líneas.
        const [row] = await sql.query(`SELECT "partitionKey", "createdAtMs" FROM ${sql.table('sale_index')} WHERE "saleId" = :id`, { id: saleId })
        const table = await writer.costTableFor(sql, row.partitionKey)
        await writer.insertCostLines(sql, table, Array.from({ length: LINES }, (_, j) => ({
          saleId, saleRef: `P${saleId}`, kind: 'SALE', docRef: null, unitType: 'PRODUCT', unitId: `u${(i * 7 + j * 131) % UNITS}`, sourceUnitId: null, categoryId: `c${(i + j) % CATEGORIES}`,
          qty: 1, costMinor: BigInt(100 + j), costSource: 'VALUED', createdAtMs: at, recognizedAtMs: Number(row.createdAtMs)
        })))
      }
      await exec(db, 'COMMIT')
    } catch (error) { await exec(db, 'ROLLBACK'); throw error }
  }
  for (let i = 0; i < 100; i++) { await writeSale(10_000_000 + i, true); await writeSale(10_000_000 + i, false) }
  const withCost = []; const without = []
  for (let i = 0; i < WRITES; i++) { let t = now(); await writeSale(i, true); withCost.push(now() - t); t = now(); await writeSale(i, false); without.push(now() - t) }
  report('escritura de venta CON costo', withCost, { lines: LINES })
  report('escritura de venta SIN costo', without)
  sizes.afterWritesWalMb = mb(`${DB}-wal`)

  // 3. Lectura de un año.
  const year = { fromMs: first.start.getTime(), toMs: partitionRange(QUARTER_KEYS[3]).end.getTime() + 150 * 86400000 }
  await exec(db, 'PRAGMA cache_size=-65536')
  const bench = async (name, fn, repeat = 3) => { const ts = []; let out; for (let i = 0; i < repeat; i++) { const t = now(); out = await fn(); ts.push(now() - t) } report(name, ts, { rows: out.length }); return out }
  const live = {}
  live.slot = await bench('año por franja SIN resumen (en vivo)', async () => await rollup.liveCost(sql, [year], 'slot'))
  live.unit = await bench('año por unidad SIN resumen (en vivo)', async () => await rollup.liveCost(sql, [year], 'unit'))
  live.category = await bench('año por categoría SIN resumen (en vivo)', async () => await rollup.liveCost(sql, [year], 'category'))

  // 4. Reconstrucción por lotes.
  peakRss = 0
  await exec(db, 'PRAGMA synchronous=OFF; PRAGMA cache_size=-262144')
  await exec(db, `DELETE FROM ${sql.table('sale_cost_rollup_dirty')}`)
  const dirty = await rollup.markAllCostSlotsDirty(sql)
  const rebuildStart = now(); let batches = 0; const batchTimes = []
  for (;;) {
    const t = now()
    await exec(db, 'BEGIN IMMEDIATE')
    const done = await rollup.refreshSaleCostRollup(sql, 2000)
    await exec(db, 'COMMIT')
    if (!done) break
    batches++; batchTimes.push(now() - t)
  }
  const rebuildSeconds = round((now() - rebuildStart) / 1000)
  console.log(`reconstrucción: ${dirty} franjas sucias, ${batches} lotes de 2000, ${rebuildSeconds} s, RSS máx ${round(peakRss / 1048576)} MB`)
  results.push({ phase: 'sale-cost', name: 'reconstrucción por lotes', slots: dirty, batches, seconds: rebuildSeconds, batchP50: round(pct(batchTimes, 0.5)), batchMax: round(Math.max(...batchTimes)), rssMaxMb: round(peakRss / 1048576) })
  await exec(db, 'PRAGMA synchronous=NORMAL; PRAGMA cache_size=-65536; PRAGMA wal_checkpoint(TRUNCATE)')
  sizes.afterRebuildMb = mb(DB); sizes.rollupRows = (await all(db, `SELECT (SELECT count(*) FROM ${sql.table('sale_cost_rollup')}) AS d, (SELECT count(*) FROM ${sql.table('sale_cost_rollup_slot')}) AS s`))[0]

  // 5. Lectura con resumen y comprobación de igualdad con el cálculo en vivo.
  const withRollup = {}
  withRollup.slot = await bench('año por franja CON resumen', async () => await rollup.rollupCostSlots(sql, year))
  withRollup.unit = await bench('año por unidad CON resumen', async () => await rollup.rollupCostByUnit(sql, year))
  withRollup.category = await bench('año por categoría CON resumen', async () => await rollup.rollupCostByCategory(sql, year))
  const sum = rows => rows.reduce((a, r) => a + r.costMinor, 0n)
  for (const k of ['slot', 'unit', 'category']) if (sum(live[k]) !== sum(withRollup[k])) throw new Error(`resumen distinto del cálculo en vivo en ${k}`)
  console.log(`igualdad resumen vs en vivo: costo total ${sum(live.slot)}`)
  if (RECONCILE) {
    const t = now(); const diffs = await rollup.reconcileSaleCost(sql, year)
    results.push({ phase: 'sale-cost', name: 'reconciliación del año', differences: diffs.length, seconds: round((now() - t) / 1000) }); console.log(`reconciliación: ${diffs.length} diferencias en ${round((now() - t) / 1000)} s`)
  }

  // 6. Planes de consulta de las lecturas por rango (una partición, una franja).
  const plans = {}
  const T = tables[QUARTER_KEYS[1]]
  const explain = async (name, query) => { plans[name] = (await all(db, `EXPLAIN QUERY PLAN ${query}`)).map(r => r.detail) }
  const lo = year.fromMs; const hi = year.toMs
  await explain('vivo: franja por rango (recognizedAtMs, kind)', `SELECT CAST("recognizedAtMs"/900000 AS INTEGER), "kind", SUM("qty"), SUM("costMinor") FROM ${T} WHERE "recognizedAtMs" >= ${lo} AND "recognizedAtMs" < ${hi} GROUP BY 1, 2`)
  await explain('vivo: devoluciones de una partición anterior', `SELECT SUM("costMinor") FROM ${T} WHERE ("recognizedAtMs" >= ${lo} AND "recognizedAtMs" < ${hi}) AND "kind" = 'RETURN'`)
  await explain('vivo: devolución de una venta (saleId, unidad)', `SELECT "kind", "qty", "costMinor" FROM ${T} WHERE "saleId" = 's1' AND "unitType" = 'PRODUCT' AND "unitId" = 'u1'`)
  await explain('vivo: historial de una unidad', `SELECT SUM("costMinor") FROM ${T} WHERE "unitType" = 'PRODUCT' AND "unitId" = 'u1' AND "recognizedAtMs" >= ${lo} AND "recognizedAtMs" < ${hi}`)
  await explain('resumen: franjas', `SELECT "slot", "kind", "qty", "costMinor" FROM ${sql.table('sale_cost_rollup_slot')} WHERE "slot" >= ${Math.ceil(lo / 900000)} AND "slot" < ${Math.floor(hi / 900000)}`)
  await explain('resumen: por unidad', `SELECT "unitType", "unitId", "kind", SUM("qty"), SUM("costMinor") FROM ${sql.table('sale_cost_rollup')} WHERE "slot" >= ${Math.ceil(lo / 900000)} AND "slot" < ${Math.floor(hi / 900000)} GROUP BY 1, 2, 3`)
  for (const [name, detail] of Object.entries(plans)) console.log(`PLAN ${name}: ${detail.join(' | ')}`)

  const summary = { phase: 'sale-cost', name: 'resumen', sales: SALES, lines: LINES, costRows: Number(costRows), loadSeconds, ...sizes, finalDbMb: mb(DB), finalWalMb: mb(`${DB}-wal`), plans }
  results.push(summary); console.log(JSON.stringify(summary))
  if (OUT) fs.appendFileSync(OUT, results.map(r => JSON.stringify(r)).join('\n') + '\n')
  clearInterval(sampler); db.close()
}
main().catch(error => { console.error(error); process.exit(1) })
