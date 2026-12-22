/* eslint-disable no-console */
/**
 * Widget «Pedidos recientes» del dashboard (getDashboardRecentOrders) a escala, con el repositorio real.
 *
 *   POS_BENCH_ROOT=<dir> node scripts/bench/recent-orders.js --db <dir>/r100k.sqlite --sales 100000 --phase generate
 *   POS_BENCH_ROOT=<dir> node scripts/bench/recent-orders.js --db <dir>/r100k.sqlite --phase measure [--runs 30] [--label antes] [--out resultados.jsonl]
 *
 * generate: migraciones reales de sale_index (+ índice status_period) y del registro de particiones, política QUARTER
 *   con 4 trimestres de 2026 creados por el enrutador de producción (plantillas reales), catálogo de estados
 *   (0–5, mezcla 85 % concluidas, 5 % en proceso, 4 % rechazadas, resto 0/1/3), 1–4 líneas por venta y el resumen
 *   por franja (sale-rollup) instalado y reconstruido, como en la aplicación.
 * measure: SequelizeDashboardCommercialRepository.getRecentOrders sobre esa base. Por escenario: p50/p95/p99, número de
 *   sentencias SQL por llamada (logging de Sequelize), bytes del resultado serializado (≈ payload GraphQL), RSS máximo y
 *   EXPLAIN QUERY PLAN de cada sentencia de la primera llamada. Valida además que recorrer todas las páginas de un rango
 *   que cruza trimestres devuelve cada venta una sola vez y en el orden esperado.
 * Los filtros nuevos (statusStates, after) los ignora el código anterior: los escenarios marcan qué API usan.
 */
require('./isolate').isolate({ requireDb: true })
process.env.TS_NODE_TRANSPILE_ONLY = 'true'
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } })
process.env.TS_NODE_PROJECT = require('path').join(__dirname, '../../tsconfig.json')
require('tsconfig-paths').register({ baseUrl: require('path').join(__dirname, '../../src'), paths: require('tsconfig-paths').loadConfig(require('path').join(__dirname, '../..')).paths })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const { Sequelize, QueryTypes } = require('sequelize')
const { partitionRegistry, partitionRouter } = require('../../src/modules/partitioning/main/partition-catalog')
const { SALE_HISTORY_GROUP } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.partitions')
const { partitionRange } = require('../../src/shared/domain/partitioning/partition-key')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const PHASE = arg('phase', 'measure'); const OUT = arg('out'); const LABEL = arg('label', 'actual')
const SALES = Number(arg('sales', 100000)); const RUNS = Number(arg('runs', 30)); const BATCH = Number(arg('batch', 20000))
if (!DB) { console.error('--db es obligatorio'); process.exit(1) }

const TENANT = 'tenant_bench000-0000-4000-8000-0000000000r0'
const T = name => `"${TENANT}.${name}"`
const QUARTERS = ['2026Q1', '2026Q2', '2026Q3', '2026Q4']
const STATUS = state => `c0ac1d00-0000-4000-8000-00000000000${state}`
const H = (expr, salt) => `(((${expr}) * 2654435761 + ${20261220 + salt} * 40503) % 4294967296)`
// 85 % concluidas (4), 5 % en proceso (2), 4 % rechazadas (5), 2 % en espera (0), 2 % aceptadas (1), 2 % listas (3).
const STATE = `(CASE WHEN ${H('i', 1)} % 100 < 85 THEN 4 WHEN ${H('i', 1)} % 100 < 90 THEN 2 WHEN ${H('i', 1)} % 100 < 94 THEN 5
  WHEN ${H('i', 1)} % 100 < 96 THEN 0 WHEN ${H('i', 1)} % 100 < 98 THEN 1 ELSE 3 END)`
const LINES = `(1 + ${H('i', 2)} % 4)`
const PRICE = `(1000 + ${H('i * 7 + j', 3)} % 400 * 100)`

const open = () => new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = {}) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const named = params => Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [`:${k}`, v instanceof Date ? v.toISOString() : v]))
const port = db => ({
  dialect: 'sqlite',
  query: (sql, params) => all(db, sql, named(params)),
  exec: (sql, params) => new Promise((res, rej) => db.run(sql, named(params), e => e ? rej(e) : res())),
  table: name => T(name)
})
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100

async function generate () {
  if (fs.existsSync(DB)) { console.error(`${DB} ya existe: bórrala o usa otra ruta`); process.exit(1) }
  const seq = new Sequelize({ dialect: 'sqlite', storage: DB, logging: false })
  const qi = seq.getQueryInterface()
  await require('../../src/modules/partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry').up(qi, TENANT)
  await require('../../src/modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index').up(qi, TENANT)
  await require('../../src/modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208140000-sale-index-status-period').up(qi, TENANT)
  await seq.close()

  const db = await open(); const sql = port(db)
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA cache_size=-524288; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;')
  await exec(db, `CREATE TABLE ${T('order_status_types')} ("idStatus" VARCHAR(36) PRIMARY KEY, "name" TEXT NOT NULL, "state" INTEGER NOT NULL);
    CREATE TABLE ${T('product_models')} ("pId" VARCHAR(36) PRIMARY KEY, "pName" TEXT);
    ${[0, 1, 2, 3, 4, 5].map(s => `INSERT INTO ${T('order_status_types')} VALUES ('${STATUS(s)}', 'estado ${s}', ${s});`).join('\n')}`)
  const plan = QUARTERS.map((key, q) => {
    const { start, end } = partitionRange(key)
    const n = Math.floor(SALES / QUARTERS.length) + (q < SALES % QUARTERS.length ? 1 : 0)
    return { key, n, start, end }
  })
  let offset = 0
  for (const q of plan) { q.from = offset + 1; offset += q.n; q.to = offset }
  const policy = await partitionRegistry.policy(sql, SALE_HISTORY_GROUP)
  if (policy.granularity === 'NONE') await partitionRegistry.activate(sql, SALE_HISTORY_GROUP, 'QUARTER', plan[0].start)
  const t0 = now()
  for (const q of plan) {
    const tables = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, q.start)
    const P = logical => String(tables[logical])
    const span = Math.floor((q.end.getTime() - q.start.getTime()) / q.n)
    const MS = `(${q.start.getTime()} + (i - ${q.from}) * ${span})`
    for (let from = q.from; from <= q.to; from += BATCH) {
      const to = Math.min(q.to, from + BATCH - 1)
      const N = `n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})`
      const K = 'k(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM k WHERE j < 4)'
      await exec(db, `BEGIN;
        WITH RECURSIVE ${N}, ${K}, g(i, gross) AS (SELECT i, sum(${PRICE}) FROM n, k WHERE j <= ${LINES} GROUP BY i)
          INSERT INTO ${P('sale')} ("saleNo","saleId","pCodeRef","shoppingCartRefCode","createdAtMs","channel","totalProductsPrice","discountType","discountValue",
            "discountAmount","netTotal","valueDelivery","tip","change","taxEngineVersion","taxIncludedTotal","taxAddedTotal")
          SELECT i, printf('%08x-0000-4000-8000-%012x', ${H('i', 4)}, i), 'T-' || printf('%08d', i), printf('REF-%012x', i), ${MS}, 1, gross,
            CASE WHEN ${H('i', 5)} % 10 = 0 THEN 'PERCENT' END, CASE WHEN ${H('i', 5)} % 10 = 0 THEN 10 END,
            CASE WHEN ${H('i', 5)} % 10 = 0 THEN gross / 10 ELSE 0 END, CASE WHEN ${H('i', 5)} % 10 = 0 THEN gross - gross / 10 ELSE gross END,
            0, 0, 0, 1, 0, 0 FROM g;
        WITH RECURSIVE ${N} INSERT INTO ${T('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","netTotal","idStatus","pSState","updatedAtMs")
          SELECT s."saleId", s."pCodeRef", '${q.key}', s."saleNo", s."createdAtMs", s."channel", s."netTotal", 'c0ac1d00-0000-4000-8000-00000000000' || ${STATE}, '1', s."createdAtMs"
          FROM n JOIN ${P('sale')} s ON s."saleNo" = n.i;
        WITH RECURSIVE ${N}, ${K} INSERT INTO ${P('sale_line')} ("lineNo","saleNo","lineId","refCodePid","productId","categoryId","name","code","barcode","itemType",
            "unitPrice","catalogPrice","quantity","free","taxCode","priceIncludesTax","taxRate","taxIncluded","taxBase","taxAmount","taxKind","taxAmountPerUnit","taxFamily","taxSource")
          SELECT i * 8 + j, i, printf('%08x-0001-4000-8000-%012x', ${H('i * 7 + j', 6)}, i * 8 + j), printf('%020x', i * 8 + j), printf('p-%06d', ${H('i * 7 + j', 7)} % 5000),
            'cat-1', 'Producto ' || (${H('i * 7 + j', 7)} % 5000), 'GEN', '770', 'PRODUCT', ${PRICE}, ${PRICE}, 1, 0, 'EXCLUIDO', 1, 0, 1, ${PRICE}, 0, 'PERCENT', 0, 'IVA', 'PRODUCT'
          FROM n, k WHERE j <= ${LINES};
        COMMIT;`)
    }
    console.log(`  ${q.key}: ${q.n} ventas, ${((now() - t0) / 1000).toFixed(0)} s`)
  }
  const rollup = require('../../src/modules/sales/infrastructure/persistence/sale-rollup')
  await rollup.installSaleRollup(sql)
  await rollup.markAllSlotsDirty(sql)
  let rebuilt = 0
  for (let step = await rollup.refreshSaleRollup(sql, 50000); step > 0; step = await rollup.refreshSaleRollup(sql, 50000)) rebuilt += step
  await exec(db, 'PRAGMA analysis_limit=400; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);')
  console.log(JSON.stringify({ sales: SALES, rollupSlots: rebuilt, sizeMb: Math.round(fs.statSync(DB).size / 1048576), seconds: Math.round((now() - t0) / 1000) }))
  db.close()
}

async function measure () {
  const statements = []
  const seq = new Sequelize({ dialect: 'sqlite', storage: DB, logging: sql => statements.push(sql.replace(/^Executing \(default\): /, '')), benchmark: false })
  await seq.query('PRAGMA cache_size=-2000; PRAGMA journal_mode=WAL;')
  // --before: el repositorio tal como está en HEAD (copia temporal junto al original, borrada al terminar).
  const repoDir = require('path').join(__dirname, '../../src/modules/dashboard_commercial/infrastructure/repositories')
  let snapshot = null
  if (process.argv.includes('--before')) {
    snapshot = require('path').join(repoDir, '.bench-before.repository.ts')
    fs.writeFileSync(snapshot, require('child_process').execFileSync('git', ['show', 'HEAD:src/modules/dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository.ts'], { cwd: require('path').join(__dirname, '../..') }))
    process.on('exit', () => { try { fs.unlinkSync(snapshot) } catch {} })
  }
  const { SequelizeDashboardCommercialRepository: Repo } = require(snapshot ?? require('path').join(repoDir, 'sequelize.dashboard.repository'))
  const repo = new Repo(TENANT)
  // El repositorio toma la instancia global de los modelos; aquí, la de la base sintética.
  Object.defineProperty(repo, 'getSequelize', { value: () => seq })
  const read = async (sql, params) => seq.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} })
  const [{ maxMs }] = await read(`SELECT MAX("createdAtMs") AS "maxMs" FROM ${T('sale_index')}`)
  const iso = ms => new Date(ms).toISOString()
  const year = { startAt: iso(Date.UTC(2026, 0, 1, 5)), endAt: iso(Date.UTC(2027, 0, 1, 5)) }
  const month = { startAt: iso(maxMs - 30 * 86400000), endAt: iso(maxMs + 1) }
  const q3q4 = { startAt: iso(partitionRange('2026Q4').start.getTime() - 3 * 86400000), endAt: iso(partitionRange('2026Q4').start.getTime() + 3 * 86400000) }
  const base = range => ({ preset: 'custom', timezone: 'America/Bogota', ...range, pageSize: 6, sortBy: 'createdAt', sortDirection: 'DESC' })
  const [{ code }] = await read(`SELECT "pCodeRef" AS "code" FROM ${T('sale_index')} WHERE "idStatus" = :s AND "createdAtMs" >= :a ORDER BY "createdAtMs" DESC LIMIT 1 OFFSET 500`,
    { s: STATUS(4), a: Date.parse(year.startAt) })
  const results = []
  let peakRss = 0
  const scenario = async (name, filter, { prepare } = {}) => {
    const f = prepare ? await prepare() : filter
    const times = []; let calls = 0; let sample = null
    for (let i = 0; i < RUNS; i++) {
      const before = statements.length
      const t = now(); const out = await repo.getRecentOrders(f); times.push(now() - t)
      calls = statements.length - before
      if (i === 0) sample = { out, sql: statements.slice(before) }
      peakRss = Math.max(peakRss, process.memoryUsage().rss)
    }
    const plans = []
    for (const sql of sample.sql) {
      if (!/^\s*SELECT/i.test(sql) || sql.includes('sqlite_master')) continue
      const plan = await seq.query(`EXPLAIN QUERY PLAN ${sql.replace(/;\s*$/, '')}`, { type: QueryTypes.SELECT })
      plans.push(plan.map(p => p.detail).join(' | '))
    }
    const r = {
      phase: 'recent-orders', label: LABEL, sales: Number(arg('sales-label', 0)) || undefined, name, runs: RUNS,
      p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)),
      sqlPerCall: calls, rows: sample.out.rows.length, total: sample.out.total ?? null, hasMore: sample.out.hasMore ?? null,
      payloadBytes: Buffer.byteLength(JSON.stringify({ data: { getDashboardRecentOrders: sample.out } })),
      rssMaxMb: Math.round(peakRss / 1048576), plans
    }
    results.push(r)
    console.log(`${LABEL} | ${name} | p50=${r.p50} p95=${r.p95} p99=${r.p99} ms | sql=${r.sqlPerCall} filas=${r.rows} total=${r.total} bytes=${r.payloadBytes} RSS=${r.rssMaxMb} MB`)
    return sample.out
  }
  // Cursor de la página N (API nueva): se obtiene antes de medir, fuera del cronómetro.
  const cursorAt = async (filter, pages) => {
    let after = null
    for (let p = 1; p < pages; p++) { const out = await repo.getRecentOrders({ ...filter, ...(after ? { after } : {}) }); after = out.nextCursor; if (!after) break }
    return after
  }
  const all6 = [0, 1, 2, 3, 4, 5]
  await scenario('mes · Todos · página 1', { ...base(month), statusStates: all6 })
  await scenario('año · Todos · página 1', { ...base(year), statusStates: all6 })
  await scenario('año · Concluidos · página 1', { ...base(year), statusStates: [4] })
  await scenario('año · Rechazados · página 1', { ...base(year), statusStates: [5] })
  await scenario('año · Todos · página 50 (offset)', { ...base(year), statusStates: all6, page: 50 })
  await scenario('año · Todos · página 50 (cursor)', null, { prepare: async () => ({ ...base(year), statusStates: all6, after: await cursorAt({ ...base(year), statusStates: all6 }, 50) }) })
  await scenario('año · búsqueda código exacto', { ...base(year), statusStates: all6, search: code })
  await scenario('año · búsqueda parcial (prefijo de 6)', { ...base(year), statusStates: all6, search: code.slice(0, 6) })
  await scenario('año · búsqueda sin coincidencias', { ...base(year), statusStates: all6, search: 'ZZ-NOPE' })
  await scenario('mes · búsqueda sin coincidencias', { ...base(month), statusStates: all6, search: 'ZZ-NOPE' })

  // Correctitud: recorrer un rango que cruza Q3→Q4 con el cursor = misma secuencia que ordenar sale_index directo.
  const expected = (await read(`SELECT "pCodeRef" AS "code" FROM ${T('sale_index')} WHERE "createdAtMs" >= :a AND "createdAtMs" < :b
      ORDER BY "createdAtMs" DESC, "partitionKey" DESC, "saleNo" DESC`, { a: Date.parse(q3q4.startAt), b: Date.parse(q3q4.endAt) })).map(r => r.code)
  const walked = []
  let after = null; let pages = 0
  if (typeof (await repo.getRecentOrders({ ...base(q3q4), statusStates: all6 })).hasMore === 'boolean') {
    do {
      const out = await repo.getRecentOrders({ ...base(q3q4), statusStates: all6, pageSize: 50, ...(after ? { after } : {}) })
      walked.push(...out.rows.map(r => r.code)); after = out.nextCursor; pages++
    } while (after && pages < 10000)
    const same = walked.length === expected.length && walked.every((c, i) => c === expected[i])
    const dupes = walked.length - new Set(walked).size
    console.log(JSON.stringify({ check: 'cursor Q3→Q4', expected: expected.length, walked: walked.length, pages, dupes, sameOrder: same }))
    results.push({ phase: 'recent-orders', label: LABEL, name: 'check cursor Q3→Q4', expected: expected.length, walked: walked.length, dupes, sameOrder: same })
    if (!same || dupes) process.exitCode = 1
  }
  if (OUT) fs.appendFileSync(OUT, results.map(r => JSON.stringify({ db: DB, ...r })).join('\n') + '\n')
  await seq.close()
}

;(PHASE === 'generate' ? generate() : measure()).catch(error => { console.error(error); process.exit(1) })
