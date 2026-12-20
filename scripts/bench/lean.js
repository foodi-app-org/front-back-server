/* eslint-disable no-console */
/**
 * Benchmark del historial ligero de ventas (ADR-P10): genera una base con las plantillas de
 * partición de producción y mide el registro de una venta completa.
 *
 * Uso (desde front-back-server):
 *   node scripts/bench/lean.js --db <archivo> --sales N --products P --phase generate
 *   node scripts/bench/lean.js --db <archivo> --sales N --products P --phase write [--iters 300] [--out resultados.jsonl]
 *
 * Mismas distribuciones que generate.js (líneas, cantidades, extras, opcionales, cortesías, tarifas),
 * para comparar con el esquema anterior: una venta = cabecera + fila en sale_index + líneas + extras +
 * opcionales + subopcionales + desglose fiscal + salidas de kardex (línea y extras).
 * Las tablas de venta salen de `sale-history.partitions.ts` y `20261208090000-sale-index.ts` (no se copian a mano).
 * Generación: índices secundarios al final (carga masiva); la fase `write` mide con todos los índices.
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
if (!process[Symbol.for('ts-node.register.instance')]) require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const os = require('os')
const { saleHistoryGroup } = require('../../src/modules/status_order/infrastructure/persistence/sale-history.partitions')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const DB = arg('db'); const PHASE = arg('phase', 'write'); const OUT = arg('out')
const SALES = Number(arg('sales', 100000)); const PRODUCTS = Number(arg('products', 10000))
const ITERS = Number(arg('iters', 300)); const BATCH = Number(arg('batch', 5000)); const SEED = Number(arg('seed', 20261207))
const KARDEX_DATE = arg('kardex-date', 'cover') // 'date' = ("createdAt") como hoy; 'cover' = ("createdAt","type","delta")
if (!DB && require.main === module) { console.error('--db es obligatorio'); process.exit(1) }

const TENANT = 'tenant_bench000-0000-4000-8000-000000000001'
const KEY = 'all'
const KEY_ALL = KEY
const T = name => `"${TENANT}.${name}"`
const P = logical => T(`${logical}_p_${KEY}`)
const PALL = P
const tag = TENANT.replace(/[^a-zA-Z0-9]/g, '').slice(-24)

const H = (expr, salt = 0) => `(((${expr}) * 2654435761 + ${SEED + salt} * 40503) % 4294967296)`
const uuid = (h, mid, low) => `printf('%08x-%04x-4000-8000-%012x', ${h}, ${mid}, ${low})`
const LINES = `(CASE WHEN ${H('i', 1)} % 100 < 10 THEN 26 + ${H('i', 2)} % 5 ELSE 5 + ${H('i', 2)} % 19 END)`
const PROD = `(1 + ${H('i * 131 + j', 3)} % ${PRODUCTS})`
const QTY = `(1 + ${H('i * 131 + j', 4)} % 3)`
const FREE = `(CASE WHEN ${H('i * 131 + j', 5)} % 100 < 5 THEN 1 ELSE 0 END)`
const price = p => `(1000 + ${H(p, 6)} % 400 * 100)`
const taxCode = p => `(CASE ${H(p, 7)} % 3 WHEN 0 THEN 'IVA_19' WHEN 1 THEN 'INC_8' ELSE 'EXCLUIDO' END)`
const taxRate = p => `(CASE ${H(p, 7)} % 3 WHEN 0 THEN 19 WHEN 1 THEN 8 ELSE 0 END)`
const productId = p => uuid(H(p, 8), 0, p)
const lineId = uuid(H('i * 131 + j', 10), 'j + 256', 'i')
const saleId = uuid(H('i', 11), 0, 'i')
const REF = `('T-' || printf('%08d', ${H('i', 12)} % 100000000) || '-' || i)`
const CART_REF = `('REF-' || printf('%08x%08x', ${H('i', 13)}, i))`
const SPAN = 3 * 365 * 86400
const MS_ALL = `((1798761600 + i * ${SPAN} / ${SALES}) * 1000)`
const EXTRAS = `(${H('i * 131 + j', 14)} % 4)`
const OPTIONALS = `(${H('i * 131 + j', 15)} % 3)`
const SUBS = `(1 + ${H('(i * 131 + j) * 7 + o', 16)} % 2)`
const LINE_GROSS = `(CASE WHEN ${FREE} = 1 THEN 0 ELSE ${price(PROD)} * ${QTY} END)`
const LINE_BASE = `(${LINE_GROSS} * 100 / (100 + ${taxRate(PROD)}))`
const LINE_NO = '(i * 32 + j)'
const CONCLUDED = 'c0ac1d00-0000-4000-8000-000000000004'
const series = (name, col, to) => `${name}(${col}) AS (SELECT 1 UNION ALL SELECT ${col} + 1 FROM ${name} WHERE ${col} < ${to})`

const open = () => new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)))
const now = () => Number(process.hrtime.bigint()) / 1e6
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const round = v => Math.round(v * 100) / 100

/** DDL de producción, separado en tablas e índices (los índices se crean después de la carga). */
function ddl () {
  const tables = []; const indexes = []
  for (const table of saleHistoryGroup.tables) {
    const statements = table.create({
      self: P(table.name), sibling: logical => P(logical),
      index: suffix => `px_${tag}_${table.name}_${KEY}_${suffix}`, serialKey: 'INTEGER PRIMARY KEY'
    })
    for (const sql of statements) (sql.startsWith('CREATE INDEX') ? indexes : tables).push(sql)
  }
  tables.push(`CREATE TABLE IF NOT EXISTS ${T('sale_index')} ("saleId" VARCHAR(36) NOT NULL PRIMARY KEY, "pCodeRef" VARCHAR(100) NOT NULL UNIQUE,
    "partitionKey" VARCHAR(8) NOT NULL, "saleNo" BIGINT NOT NULL, "createdAtMs" BIGINT NOT NULL, "channel" INTEGER NOT NULL DEFAULT 0,
    "tableId" VARCHAR(36), "netTotal" DECIMAL(14,2), "idStatus" VARCHAR(36) NOT NULL, "boardStatusId" VARCHAR(36),
    "pSState" VARCHAR(36) NOT NULL, "updatedAtMs" BIGINT NOT NULL) WITHOUT ROWID`)
  const six = s => `six_${tag}_${s}`
  indexes.push(`CREATE INDEX IF NOT EXISTS "${six('created')}" ON ${T('sale_index')} ("createdAtMs")`,
    `CREATE INDEX IF NOT EXISTS "${six('status')}" ON ${T('sale_index')} ("idStatus", "createdAtMs")`,
    `CREATE INDEX IF NOT EXISTS "${six('table')}" ON ${T('sale_index')} ("tableId", "createdAtMs")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "${six('location')}" ON ${T('sale_index')} ("partitionKey", "saleNo")`)
  // Kardex con la forma de producción y sus índices (migración 20261207170500).
  tables.push(`CREATE TABLE IF NOT EXISTS ${T('stock_history')} ("id" UUID PRIMARY KEY, "pId" VARCHAR(36) NOT NULL, "delta" INTEGER NOT NULL,
    "type" VARCHAR(32) NOT NULL, "meta" TEXT, "createdAt" DATETIME, "updatedAt" DATETIME, "unitCostMinor" BIGINT, "valueDeltaMinor" BIGINT,
    "sourceDocType" VARCHAR(40), "sourceDocId" VARCHAR(36))`)
  indexes.push(`CREATE INDEX IF NOT EXISTS "bx_kardex_unit_date" ON ${T('stock_history')} ("pId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "bx_kardex_source" ON ${T('stock_history')} ("sourceDocType", "sourceDocId")`,
    KARDEX_DATE === 'cover'
      ? `CREATE INDEX IF NOT EXISTS "bx_kardex_date_cover" ON ${T('stock_history')} ("createdAt", "type", "delta")`
      : `CREATE INDEX IF NOT EXISTS "bx_kardex_date" ON ${T('stock_history')} ("createdAt")`)
  return { tables, indexes }
}

/**
 * Ventas [from, to] completas, en una transacción.
 * opts (quarters.js): P = nombre físico por tabla lógica, key = partitionKey de sale_index, ms = expresión SQL del instante (ms) de la venta i.
 */
function salesSql (from, to, opts = {}) {
  const P = opts.P ?? PALL; const KEY = opts.key ?? KEY_ALL
  const MS = opts.ms ?? MS_ALL; const TS = `strftime('%Y-%m-%d %H:%M:%f +00:00', (${MS}) / 1000.0, 'unixepoch')`
  const N = `n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})`
  const K = series('k', 'j', 30)
  const lines = `FROM n, k WHERE j <= ${LINES}`
  return `BEGIN;
    WITH RECURSIVE ${N}, ${K}, g(i, gross, tax) AS (SELECT i, sum(${LINE_GROSS}), sum(${LINE_GROSS} - ${LINE_BASE}) ${lines} GROUP BY i)
      INSERT INTO ${P('sale')} ("saleNo","saleId","pCodeRef","shoppingCartRefCode","createdAtMs","channel","totalProductsPrice","discountType","discountValue",
        "discountAmount","netTotal","valueDelivery","tip","change","taxEngineVersion","taxIncludedTotal","taxAddedTotal")
      SELECT i, ${saleId}, ${REF}, ${CART_REF}, ${MS}, 1, gross,
        CASE WHEN ${H('i', 40)} % 10 = 0 THEN 'PERCENT' END, CASE WHEN ${H('i', 40)} % 10 = 0 THEN 10 END,
        CASE WHEN ${H('i', 41)} % 50 = 0 THEN gross WHEN ${H('i', 40)} % 10 = 0 THEN gross / 10 ELSE 0 END,
        CASE WHEN ${H('i', 41)} % 50 = 0 THEN 0 WHEN ${H('i', 40)} % 10 = 0 THEN gross - gross / 10 ELSE gross END,
        0, CASE WHEN ${H('i', 42)} % 10 < 3 THEN 2000 ELSE 0 END, 0, 1, tax, 0 FROM g;
    WITH RECURSIVE ${N} INSERT INTO ${T('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","netTotal","idStatus","pSState","updatedAtMs")
      SELECT s."saleId", s."pCodeRef", '${KEY.toUpperCase()}', s."saleNo", s."createdAtMs", s."channel", s."netTotal", '${CONCLUDED}', '1', s."createdAtMs"
      FROM n JOIN ${P('sale')} s ON s."saleNo" = n.i;
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${P('sale_line')} ("lineNo","saleNo","lineId","refCodePid","productId","categoryId","name","code","barcode","itemType",
        "unitPrice","catalogPrice","quantity","free","taxCode","priceIncludesTax","taxRate","taxIncluded","taxBase","taxAmount","taxKind","taxAmountPerUnit","taxFamily","taxSource")
      SELECT ${LINE_NO}, i, ${lineId}, printf('%020x', i * 131 + j), ${productId(PROD)}, ${uuid(H(`1 + ${PROD} % 50`, 20), 1, `1 + ${PROD} % 50`)},
        'Producto ' || ${PROD}, 'GEN-' || printf('%07d', ${PROD}), printf('770%010d', ${PROD}), 'PRODUCT',
        CASE WHEN ${FREE} = 1 THEN 0 ELSE ${price(PROD)} END, ${price(PROD)}, ${QTY}, ${FREE}, ${taxCode(PROD)}, 1, ${taxRate(PROD)}, 1,
        ${LINE_BASE}, ${LINE_GROSS} - ${LINE_BASE}, 'PERCENT', (${LINE_GROSS} - ${LINE_BASE}) / ${QTY}, 'IVA', 'PRODUCT' ${lines};
    WITH RECURSIVE ${N}, ${K}, ${series('e', 'x', 3)} INSERT INTO ${P('sale_line_extra')} ("lineNo","extraId","name","unitPrice","quantity")
      SELECT ${LINE_NO}, ${uuid(H(`${PROD} * 4 + x`, 22), 'x', PROD)}, 'Extra ' || x, 500 * x, ${QTY} FROM n, k, e WHERE j <= ${LINES} AND x <= ${EXTRAS};
    WITH RECURSIVE ${N}, ${K}, ${series('q', 'o', 2)} INSERT INTO ${P('sale_line_optional')} ("optionalNo","lineNo","optionalId","code","name","required","maxChoices","minChoices")
      SELECT ${LINE_NO} * 4 + o, ${LINE_NO}, printf('c%08x%x', ${PROD}, o), printf('c%08x%x', ${PROD}, o), 'Opción ' || o, 0, 1, 0 FROM n, k, q WHERE j <= ${LINES} AND o <= ${OPTIONALS};
    WITH RECURSIVE ${N}, ${K}, ${series('q', 'o', 2)}, ${series('u', 's', 2)} INSERT INTO ${P('sale_line_sub_optional')} ("optionalNo","subOptionalId","code","groupCode","name")
      SELECT ${LINE_NO} * 4 + o, ${uuid(H(`(${PROD} * 4 + o) * 4 + s`, 24), 'o * 16 + s', PROD)}, printf('s%08x%x%x', ${PROD}, o, s), printf('c%08x%x', ${PROD}, o), 'Variante ' || s
      FROM n, k, q, u WHERE j <= ${LINES} AND o <= ${OPTIONALS} AND s <= ${SUBS};
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${P('sale_tax')} ("saleNo","taxCode","taxKind","rate","base","tax","lineCount","family")
      SELECT i, ${taxCode(PROD)}, 'PERCENT', ${taxRate(PROD)}, sum(${LINE_BASE}), sum(${LINE_GROSS} - ${LINE_BASE}), count(*), 'IVA' ${lines} GROUP BY i, ${taxCode(PROD)};
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${T('stock_history')} ("id","pId","delta","type","meta","createdAt","updatedAt","sourceDocType","sourceDocId")
      SELECT ${uuid(H('i * 131 + j', 30), 'j', 'i')}, ${productId(PROD)}, -${QTY}, 'DECREMENT', '{"requested":' || ${QTY} || '}', ${TS}, ${TS}, 'SALE', ${REF} ${lines};
    WITH RECURSIVE ${N}, ${K}, ${series('e', 'x', 3)} INSERT INTO ${T('stock_history')} ("id","pId","delta","type","meta","createdAt","updatedAt","sourceDocType","sourceDocId")
      SELECT ${uuid(H('(i * 131 + j) * 4 + x', 31), 'j * 16 + x', 'i')}, ${uuid(H(`${PROD} * 4 + x`, 22), 'x', PROD)}, -${QTY}, 'DECREMENT', '{"requested":' || ${QTY} || '}', ${TS}, ${TS}, 'SALE', ${REF}
      FROM n, k, e WHERE j <= ${LINES} AND x <= ${EXTRAS};
    COMMIT;`
}

async function count (db) { return (await all(db, `SELECT count(*) c FROM ${T('sale_index')}`))[0].c }

async function generate (db) {
  const { tables, indexes } = ddl()
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA cache_size=-1048576; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;')
  await exec(db, 'BEGIN;' + tables.map(s => s + ';').join('') + 'COMMIT;')
  const done = await count(db)
  console.log(`node ${process.version}; ventas=${SALES} (ya hay ${done}) productos=${PRODUCTS}`)
  const t0 = now()
  for (let from = done + 1; from <= SALES; from += BATCH) {
    const to = Math.min(SALES, from + BATCH - 1)
    await exec(db, salesSql(from, to))
    if (to % (BATCH * 20) === 0 || to === SALES) console.log(`  ${to} ventas, ${((now() - t0) / 1000).toFixed(0)} s`)
  }
  for (const sql of indexes) { const t = now(); await exec(db, sql); console.log(`  índice ${/"([^"]+)"/.exec(sql)[1]}: ${((now() - t) / 1000).toFixed(0)} s`) }
  await exec(db, 'PRAGMA analysis_limit=400; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);')
  const rows = {}
  for (const name of [...saleHistoryGroup.tables.map(t => `${t.name}_p_${KEY}`), 'sale_index', 'stock_history']) rows[name] = (await all(db, `SELECT count(*) c FROM ${T(name)}`))[0].c
  console.log(JSON.stringify({ rows, sizeMb: Math.round(fs.statSync(DB).size / 1048576), seconds: Math.round((now() - t0) / 1000) }))
}

async function write (db) {
  const results = []
  const report = (name, times) => {
    const r = { phase: 'lean-write', name, n: times.length, p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)) }
    results.push(r); console.log(`lean-write | ${name} | n=${r.n} p50=${r.p50} p95=${r.p95} p99=${r.p99} ms`)
  }
  let next = (await all(db, `SELECT max("saleNo") m FROM ${P('sale')}`))[0].m + 1
  for (const sync of ['NORMAL', 'FULL']) {
    await exec(db, `PRAGMA synchronous=${sync};`)
    for (let i = 0; i < 30; i++) await exec(db, salesSql(next, next++))
    const times = []
    for (let i = 0; i < ITERS; i++) { const sql = salesSql(next, next); next++; const t0 = now(); await exec(db, sql); times.push(now() - t0) }
    report(`venta completa (historial ligero), conexión reutilizada, synchronous=${sync}`, times)
  }
  return results
}

async function main () {
  const db = await open()
  if (PHASE === 'generate') { await generate(db); db.close(); return }
  await exec(db, 'PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA cache_size=-2000; PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=4000;')
  const meta = {
    phase: PHASE, node: process.version, sqlite: (await all(db, 'select sqlite_version() v'))[0].v, platform: `${process.platform}/${process.arch}`,
    cpu: os.cpus()[0].model, ramGb: Math.round(os.totalmem() / 1073741824), sales: await count(db), products: PRODUCTS,
    dbMb: Math.round(fs.statSync(DB).size / 1048576), kardexDateIndex: KARDEX_DATE, date: new Date().toISOString()
  }
  console.log(JSON.stringify(meta))
  const results = await write(db)
  db.close()
  if (OUT) fs.appendFileSync(OUT, JSON.stringify({ meta, results }) + '\n')
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1) })
module.exports = { salesSql, ddl, T, TENANT }
