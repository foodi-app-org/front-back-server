/* eslint-disable no-console */
/**
 * Métricas financieras de la tendencia (Parte B) y consultas de compras/mermas, a escala.
 *
 *   node scripts/bench/dashboard-metrics.js --db /Volumes/Externo/bench-pos/sale-cost/c100000.sqlite [--runs 30] [--year 2026]
 *        [--purchases 200000] [--out resultados.jsonl]
 *
 *  1. Tendencia (motor + fuente de costo reales) de un año por mes / semana / día con 3 métricas y con todas las que
 *     usan costo y ventas, sobre los datos de la Parte A (sale_cost_line + resumen por franja). La fuente de VENTAS se
 *     entrega vacía: esos datos no traen el resumen de ventas ni el catálogo de estados, y la lectura de ventas es la que
 *     ya usa la gráfica sin métricas (no cambia). Se mide, por tanto, el costo añadido por pedir métricas de costo.
 *  2. Rentabilidad por producto / categoría: la lectura de costo en vivo (unitTotals / categoryTotals) y el cálculo en memoria.
 *  3. Compras y mermas: base sintética (`--purchases` facturas) con y sin los índices por fecha contable: tiempo y
 *     EXPLAIN QUERY PLAN de las consultas agrupadas por fecha contable.
 * Todo se mide (p50/p95/p99 sobre --runs ejecuciones y RSS máximo); nada se extrapola.
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
process.env.TS_NODE_TRANSPILE_ONLY = 'true'
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } })
require('tsconfig-paths').register({ baseUrl: require('path').join(__dirname, '../../src'), paths: require('tsconfig-paths').loadConfig(require('path').join(__dirname, '../..')).paths })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const os = require('os')
const path = require('path')
// El catálogo primero (ciclo de importación preexistente de las plantillas).
require('../../src/modules/partitioning/main/partition-catalog')
const { TENANT } = require('./lean')
const rollup = require('../../src/modules/inventory_valuation/infrastructure/persistence/sale-cost-rollup')
const { computeMetrics } = require('../../src/modules/dashboard_commercial/domain/metrics/metric-engine')
const { metricCatalog, resolveMetrics } = require('../../src/modules/dashboard_commercial/domain/metrics/metric-registry')
const { createCostMetricSource } = require('../../src/modules/dashboard_commercial/infrastructure/metrics/cost-metric-source')
const { enumerateBuckets } = require('../../src/shared/utils/period-range.utils')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const OUT = arg('out'); const RUNS = Number(arg('runs', 30)); const YEAR = Number(arg('year', 2026)); const PURCHASES = Number(arg('purchases', 200000))
if (!DB) { console.error('--db es obligatorio'); process.exit(1) }
const ZONE = 'America/Bogota'
const open = (file, mode) => new Promise((res, rej) => { const d = new sqlite3.Database(file, mode, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = {}) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const named = params => Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [`:${k}`, v]))
const port = db => ({ dialect: 'sqlite', query: (sql, params) => all(db, sql, named(params)), exec: (sql, params) => new Promise((res, rej) => db.run(sql, named(params), e => e ? rej(e) : res())), table: name => `"${TENANT}.${name}"` })
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100
const results = []
let peakRss = 0
const rss = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }
async function measure (name, fn, extra = {}) {
  const times = []
  for (let i = 0; i < RUNS; i++) { const t = now(); await fn(); times.push(now() - t); rss() }
  const r = { phase: 'dashboard-metrics', name, runs: RUNS, p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)), rssMaxMb: Math.round(peakRss / 1048576), ...extra }
  results.push(r); console.log(`${name} | runs=${RUNS} p50=${r.p50} p95=${r.p95} p99=${r.p99} ms | RSS máx ${r.rssMaxMb} MB`)
}

const yearRange = { startAt: new Date(Date.UTC(YEAR, 0, 1, 5)).toISOString(), endAt: new Date(Date.UTC(YEAR + 1, 0, 1, 5)).toISOString() }
const previousRange = { startAt: new Date(Date.UTC(YEAR - 1, 0, 1, 5)).toISOString(), endAt: yearRange.startAt }

async function trendBench (db) {
  const sql = port(db)
  const store = { slotTotals: range => rollup.rollupCostSlots(sql, range) }
  const costOnly = metricCatalog().filter(d => d.requires.every(s => s === 'cost' || s === 'sales')).map(d => d.id)
  const sets = { '3 métricas (cogs, net_cogs, cost_coverage_units)': ['cogs', 'net_cogs', 'cost_coverage_units'], [`${costOnly.length} métricas de ventas+costo (ventas vacías)`]: costOnly }
  for (const granularity of ['month', 'week', 'day']) {
    const keys = enumerateBuckets(yearRange, granularity, ZONE)
    const prevKeys = enumerateBuckets(previousRange, granularity, ZONE)
    for (const [label, ids] of Object.entries(sets)) {
      const definitions = resolveMetrics(ids)
      await measure(`tendencia año por ${granularity} (${keys.length} intervalos) · ${label}`, () => computeMetrics({
        definitions, granularity, timezone: ZONE,
        sources: { sales: { load: async () => new Map() }, cost: createCostMetricSource('bench', store) },
        current: { range: yearRange, buckets: keys.map(bucket => ({ bucket, status: 'closed' })) },
        previous: { range: previousRange, buckets: prevKeys.map(bucket => ({ bucket, status: 'closed' })) }
      }))
    }
  }
}

async function profitabilityBench (db) {
  const sql = port(db)
  const range = { fromMs: Date.parse(yearRange.startAt), toMs: Date.parse(yearRange.endAt) }
  const { calculateRows, sortRows } = require('../../src/modules/dashboard_commercial/domain/metrics/profitability')
  await measure('rentabilidad por producto: costo en vivo (unitTotals) del año', () => rollup.rollupCostByUnit(sql, range))
  await measure('rentabilidad por categoría: costo (categoryTotals) del año', () => rollup.rollupCostByCategory(sql, range))
  const units = await rollup.rollupCostByUnit(sql, range)
  const facts = new Map()
  for (const row of units) {
    const f = facts.get(row.unitId) ?? { key: row.unitId, saleNetMinor: 1000n, saleUnits: 1, refundUnits: 0, refundExTaxMinor: 0n, saleCostMinor: 0n, saleUnknownQty: 0, returnCostMinor: 0n, returnUnknownQty: 0 }
    facts.set(row.unitId, f)
    if (row.kind === 'SALE') { f.saleCostMinor += row.costMinor; f.saleUnknownQty += row.unknownQty } else { f.returnCostMinor += row.costMinor }
  }
  await measure(`rentabilidad: cálculo en memoria + orden de ${facts.size} productos`, async () => sortRows(calculateRows([...facts.values()], 0n), 'PROFIT_DESC'), { products: facts.size })
}

/** Base sintética de compras y libro diario: sin índices por fecha y con ellos. */
async function purchasesBench () {
  const file = path.join(os.tmpdir(), `bench-dashboard-purchases-${process.pid}.sqlite`)
  fs.rmSync(file, { force: true })
  const db = await open(file, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE)
  const days = 3 * 365
  const date = d => `date('${YEAR - 2}-01-01', '+' || (${d}) || ' days')`
  await exec(db, `
    PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
    CREATE TABLE supplier_invoices ("id" TEXT PRIMARY KEY, "idStore" TEXT, "accountingDate" TEXT, "status" TEXT, "totalMinor" INTEGER, "taxMinor" INTEGER, "deductibleMinor" INTEGER);
    CREATE TABLE supplier_credit_notes ("id" TEXT PRIMARY KEY, "idStore" TEXT, "accountingDate" TEXT, "totalMinor" INTEGER, "taxMinor" INTEGER, "deductibleMinor" INTEGER);
    CREATE TABLE goods_receipts ("id" TEXT PRIMARY KEY, "idStore" TEXT, "accountingDate" TEXT, "status" TEXT, "costMinor" INTEGER);
    CREATE TABLE supplier_payments ("id" TEXT PRIMARY KEY, "idStore" TEXT, "accountingDate" TEXT, "status" TEXT, "amountMinor" INTEGER, "appliedMinor" INTEGER);
    CREATE TABLE accounting_accounts ("id" TEXT PRIMARY KEY, "idStore" TEXT, "code" TEXT);
    CREATE TABLE journal_entries ("id" TEXT PRIMARY KEY, "idStore" TEXT, "number" INTEGER, "accountingDate" TEXT);
    CREATE TABLE journal_entry_lines ("id" TEXT PRIMARY KEY, "entryId" TEXT, "accountId" TEXT, "debitMinor" INTEGER, "creditMinor" INTEGER);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PURCHASES}) INSERT INTO supplier_invoices SELECT 'i' || i, 's1', ${date(`(i * 7919) % ${days}`)}, CASE WHEN i % 50 = 0 THEN 'VOIDED' ELSE 'POSTED' END, 100000 + i % 90000, 19000, 19000 FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${Math.round(PURCHASES / 10)}) INSERT INTO supplier_credit_notes SELECT 'c' || i, 's1', ${date(`(i * 104729) % ${days}`)}, 11900, 1900, 1900 FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PURCHASES}) INSERT INTO goods_receipts SELECT 'g' || i, 's1', ${date(`(i * 7907) % ${days}`)}, 'POSTED', 90000 FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${Math.round(PURCHASES * 0.75)}) INSERT INTO supplier_payments SELECT 'p' || i, 's1', ${date(`(i * 7901) % ${days}`)}, 'POSTED', 60000, 45000 FROM n;
    INSERT INTO accounting_accounts VALUES ('a-519530', 's1', '519530'), ('a-1435', 's1', '1435'), ('a-1105', 's1', '1105'), ('a-4135', 's1', '4135');
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PURCHASES * 2}) INSERT INTO journal_entries SELECT 'e' || i, 's1', i, ${date(`(i * 7883) % ${days}`)} FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PURCHASES * 2}) INSERT INTO journal_entry_lines SELECT 'l' || i, 'e' || i, CASE WHEN i % 40 = 0 THEN 'a-519530' WHEN i % 3 = 0 THEN 'a-1105' ELSE 'a-4135' END, 20000, 0 FROM n;
    ANALYZE;`)
  const from = `${YEAR}-01-01`; const to = `${YEAR}-12-31`
  const queries = {
    'facturas por fecha contable': { sql: `SELECT "accountingDate", SUM("totalMinor"), SUM("taxMinor"), SUM("deductibleMinor") FROM supplier_invoices WHERE "idStore" = :s AND "accountingDate" BETWEEN :f AND :t AND "status" = 'POSTED' GROUP BY "accountingDate"`, index: `CREATE INDEX si_acct ON supplier_invoices ("idStore", "accountingDate")` },
    'notas crédito por fecha contable': { sql: `SELECT "accountingDate", SUM("totalMinor") FROM supplier_credit_notes WHERE "idStore" = :s AND "accountingDate" BETWEEN :f AND :t GROUP BY "accountingDate"`, index: `CREATE INDEX scn_acct ON supplier_credit_notes ("idStore", "accountingDate")` },
    'recepciones por fecha contable': { sql: `SELECT "accountingDate", SUM("costMinor") FROM goods_receipts WHERE "idStore" = :s AND "accountingDate" BETWEEN :f AND :t AND "status" = 'POSTED' GROUP BY "accountingDate"`, index: `CREATE INDEX gr_acct ON goods_receipts ("idStore", "accountingDate")` },
    'pagos por fecha contable': { sql: `SELECT "accountingDate", SUM("amountMinor"), SUM("appliedMinor") FROM supplier_payments WHERE "idStore" = :s AND "accountingDate" BETWEEN :f AND :t AND "status" = 'POSTED' GROUP BY "accountingDate"`, index: `CREATE INDEX sp_acct ON supplier_payments ("idStore", "accountingDate")` },
    'mermas 519530 por fecha contable (cuenta primero, como el adaptador)': { sql: `SELECT e."accountingDate", SUM(l."debitMinor" - l."creditMinor") FROM journal_entry_lines l JOIN journal_entries e ON e."id" = l."entryId" AND e."idStore" = :s WHERE l."accountId" = 'a-519530' AND e."accountingDate" >= :f AND e."accountingDate" <= :t GROUP BY e."accountingDate"`, index: `CREATE INDEX journal_entries_date ON journal_entries ("idStore", "accountingDate", "number"); CREATE INDEX journal_lines_account ON journal_entry_lines ("accountId", "entryId")` }
  }
  const params = { ':s': 's1', ':f': from, ':t': to }
  const run = (sql) => new Promise((res, rej) => db.all(sql, params, (e, r) => e ? rej(e) : res(r)))
  const plan = async sql => (await run(`EXPLAIN QUERY PLAN ${sql}`)).map(r => r.detail).join(' | ')
  for (const phase of ['sin índices', 'con índices']) {
    if (phase === 'con índices') { for (const q of Object.values(queries)) await exec(db, q.index); await exec(db, 'ANALYZE') }
    for (const [name, q] of Object.entries(queries)) {
      console.log(`PLAN ${phase} · ${name}: ${await plan(q.sql)}`)
      results.push({ phase: 'dashboard-metrics', name: `plan ${phase} · ${name}`, plan: await plan(q.sql) })
      await measure(`${name} (${YEAR}) ${phase}`, () => run(q.sql), { rows: PURCHASES })
    }
  }
  db.close(); fs.rmSync(file, { force: true })
}

(async () => {
  const db = await open(DB, sqlite3.OPEN_READONLY)
  console.log(`datos de costo: ${DB}; compras sintéticas: ${PURCHASES} facturas; ${RUNS} ejecuciones por medición`)
  await trendBench(db)
  await profitabilityBench(db)
  db.close()
  await purchasesBench()
  if (OUT) fs.appendFileSync(OUT, results.map(r => JSON.stringify(r)).join('\n') + '\n')
})().catch(error => { console.error(error); process.exit(1) })
