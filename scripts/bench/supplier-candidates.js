/* eslint-disable no-console */
/**
 * Búsqueda de candidatos del selector de proveedor (`supplierProductCandidates`).
 * Mide p50/p95/p99 y `EXPLAIN QUERY PLAN` de la consulta por prefijo de nombre y por código
 * sobre un SQLite temporal con los índices reales de `product_models`
 * (`(pState,pName)`, `pCode`, `ProBarCode`). No toca ninguna base del POS.
 *
 * Uso: node scripts/bench/supplier-candidates.js [--products 50000] [--runs 200] [--clients 8]
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const sqlite3 = require('sqlite3')

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index > 0 ? Number(process.argv[index + 1]) : fallback
}
const PRODUCTS = arg('products', 50000)
const RUNS = arg('runs', 200)
const CLIENTS = arg('clients', 8)
const STORE = 'store-bench'
const PAGE = 26

const BASES = ['Arroz', 'Aceite', 'Azúcar', 'Árbol de tomate', 'Ñame', 'Café', 'Queso', 'Pan', 'Leche', 'Harina', 'Jabón', 'Atún', 'Piña', 'Plátano', 'Pollo', 'Carne', 'Cerveza', 'Gaseosa', 'Agua', 'Panela', 'Arepa', 'Arveja', 'Avena', 'Ají', 'Ñoquis', 'Úrsula galletas', 'Éclair', 'Yuca', 'Zanahoria', 'Mantequilla']
const BRANDS = ['Diana', 'Roa', 'Colanta', 'Alpina', 'Ramo', 'Zenú', 'Postobón', 'Bavaria', 'Noel', 'La Constancia', 'Doria', 'Éxito']
const SIZES = ['250 g', '500 g', '1 kg', '5 kg', '300 ml', '1 L', '2,5 L', 'x6', 'x12', 'x24']

let seed = 20261211
const random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}
const pick = list => list[Math.floor(random() * list.length)]
const productName = index => {
  const name = `${pick(BASES)} ${pick(BRANDS)} ${pick(SIZES)} ${index}`
  const casing = random()
  return casing < 0.1 ? name.toUpperCase() : casing < 0.2 ? name.toLowerCase() : name
}

const open = file => new Promise((resolve, reject) => {
  const db = new sqlite3.Database(file, error => error ? reject(error) : resolve(db))
})
const run = (db, sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, error => error ? reject(error) : resolve()))
const all = (db, sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)))
const close = db => new Promise(resolve => db.close(() => resolve()))

/** Misma expresión que arma el repositorio: lower() de SQLite solo convierte ASCII; la ñ es letra propia. */
const FOLDS = [['Á', 'a'], ['á', 'a'], ['É', 'e'], ['é', 'e'], ['Í', 'i'], ['í', 'i'], ['Ó', 'o'], ['ó', 'o'], ['Ú', 'u'], ['ú', 'u'], ['Ü', 'u'], ['ü', 'u'], ['Ñ', 'ñ']]
const fold = text => FOLDS.reduce((value, [from, to]) => value.split(from).join(to), text.normalize('NFC').toLowerCase())
const prefixSql = prefix => FOLDS.reduce((expression, [from, to]) => `replace(${expression}, '${from}', '${to}')`, `lower(substr("pName", 1, ${[...prefix].length}))`)
const RANGES = process.argv.includes('--ranges')
/** Rangos de la letra inicial y sus variantes: acotan el recorrido del índice (pState, pName). */
const initialRanges = prefix => {
  const first = [...prefix][0]
  const variants = new Set([first, first.toUpperCase(), ...FOLDS.filter(([, to]) => to === first).map(([from]) => from)])
  return `(${[...variants].map(letter => `("pName" >= '${letter}' AND "pName" < '${String.fromCodePoint(letter.codePointAt(0) + 1)}')`).join(' OR ')})`
}
const nameQuery = (search, cursor) => {
  const prefix = fold(search.trim())
  const after = (cursor ? ' AND "pName" >= ? AND ("pName" > ? OR ("pName" = ? AND "pId" > ?))' : '') + (RANGES ? ` AND ${initialRanges(prefix)}` : '')
  return {
    sql: `SELECT "pId", "pName", "pCode", "ProBarCode" FROM "product_models" WHERE "idStore" = ? AND "pState" = 1 AND ${prefixSql(prefix)} = ?${after} ORDER BY "pName" ASC, "pId" ASC LIMIT ${PAGE}`,
    params: cursor ? [STORE, prefix, cursor.name, cursor.name, cursor.name, cursor.id] : [STORE, prefix]
  }
}
const codeQuery = code => ({
  sql: `SELECT "pId", "pName", "pCode", "ProBarCode" FROM "product_models" WHERE "idStore" = ? AND "pState" = 1 AND ("pCode" = ? OR "ProBarCode" = ?) ORDER BY "pName" ASC, "pId" ASC LIMIT ${PAGE}`,
  params: [STORE, code.toUpperCase(), code]
})

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]
const summary = times => {
  const sorted = [...times].sort((a, b) => a - b)
  return { p50: percentile(sorted, 0.5).toFixed(2), p95: percentile(sorted, 0.95).toFixed(2), p99: percentile(sorted, 0.99).toFixed(2) }
}
const timed = async (db, query) => {
  const start = process.hrtime.bigint()
  const rows = await all(db, query.sql, query.params)
  return { ms: Number(process.hrtime.bigint() - start) / 1e6, rows }
}
const measure = async (db, label, query) => {
  const times = []
  let rows = []
  for (let index = 0; index < RUNS; index++) {
    const result = await timed(db, query)
    times.push(result.ms)
    rows = result.rows
  }
  const plan = (await all(db, `EXPLAIN QUERY PLAN ${query.sql}`, query.params)).map(row => row.detail).join(' | ')
  console.log(JSON.stringify({ case: label, rows: rows.length, ...summary(times), plan }))
  return rows
}

const main = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-bench-candidates-'))
  const file = path.join(dir, 'bench.sqlite')
  const db = await open(file)
  try {
    await run(db, 'PRAGMA journal_mode = WAL')
    await run(db, 'CREATE TABLE "product_models" ("pId" TEXT PRIMARY KEY, "idStore" TEXT, "pName" TEXT, "pCode" TEXT, "ProBarCode" TEXT, "pState" INTEGER)')
    await run(db, 'BEGIN')
    const insert = db.prepare('INSERT INTO "product_models" ("pId", "idStore", "pName", "pCode", "ProBarCode", "pState") VALUES (?, ?, ?, ?, ?, ?)')
    for (let index = 0; index < PRODUCTS; index++) {
      const id = `p-${String(index).padStart(8, '0')}`
      insert.run(id, STORE, productName(index), `SKU-${index}`, `770${String(index).padStart(10, '0')}`, random() < 0.05 ? -1 : 1)
    }
    await new Promise((resolve, reject) => insert.finalize(error => error ? reject(error) : resolve()))
    await run(db, 'COMMIT')
    await run(db, 'CREATE INDEX "product_state_name" ON "product_models" ("pState", "pName")')
    await run(db, 'CREATE INDEX "product_code" ON "product_models" ("pCode")')
    await run(db, 'CREATE INDEX "product_barcode" ON "product_models" ("ProBarCode")')
    await run(db, 'ANALYZE')
    console.log(JSON.stringify({ products: PRODUCTS, runs: RUNS, clients: CLIENTS, sqlite: (await all(db, 'SELECT sqlite_version() AS v'))[0].v }))

    await measure(db, 'nombre frecuente «ar»', nameQuery('ar'))
    await measure(db, 'nombre con acento «ár»', nameQuery('ár'))
    await measure(db, 'sin acento encuentra acento «arbol»', nameQuery('arbol'))
    await measure(db, 'nombre con ñ «ña»', nameQuery('ña'))
    await measure(db, 'nombre largo «arroz diana»', nameQuery('arroz diana'))
    await measure(db, 'último prefijo «zanahoria»', nameQuery('zanahoria'))
    await measure(db, 'sin resultados «xq»', nameQuery('xq'))
    await measure(db, 'código exacto', codeQuery(`SKU-${PRODUCTS - 1}`))
    await measure(db, 'código inexistente', codeQuery('NO-EXISTE'))

    // Páginas profundas: se recorre el cursor como lo hace el cliente.
    let cursor = null
    const deep = []
    for (let pageNumber = 1; pageNumber <= 200; pageNumber++) {
      const result = await timed(db, nameQuery('ar', cursor))
      deep.push(result.ms)
      if (result.rows.length < PAGE) break
      const last = result.rows[PAGE - 2]
      cursor = { name: last.pName, id: last.pId }
    }
    console.log(JSON.stringify({ case: 'páginas profundas «ar»', pages: deep.length, ...summary(deep), last: deep.at(-1).toFixed(2) }))
    const plan = nameQuery('ar', cursor)
    console.log(JSON.stringify({ case: 'plan con cursor', plan: (await all(db, `EXPLAIN QUERY PLAN ${plan.sql}`, plan.params)).map(row => row.detail).join(' | ') }))

    // Concurrencia: lectores independientes sobre el mismo archivo WAL.
    const mix = [nameQuery('ar'), nameQuery('ña'), nameQuery('xq'), nameQuery('zanahoria'), codeQuery('SKU-10'), nameQuery('ca')]
    const clients = await Promise.all(Array.from({ length: CLIENTS }, () => open(file)))
    const concurrent = []
    const started = process.hrtime.bigint()
    await Promise.all(clients.map(async (client, clientIndex) => {
      for (let index = 0; index < RUNS; index++) concurrent.push((await timed(client, mix[(index + clientIndex) % mix.length])).ms)
    }))
    const seconds = Number(process.hrtime.bigint() - started) / 1e9
    console.log(JSON.stringify({ case: `concurrencia ${CLIENTS} lectores (mezcla)`, queries: concurrent.length, qps: Math.round(concurrent.length / seconds), ...summary(concurrent) }))
    await Promise.all(clients.map(close))
  } finally {
    await close(db)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
