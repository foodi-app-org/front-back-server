/* eslint-disable no-console */
/**
 * Generador reproducible de datos sintéticos sobre el ESQUEMA REAL del backend
 * (scripts/bench/schema/*.sql, extraído de una base creada por las migraciones).
 *
 * Uso (desde front-back-server):
 *   node scripts/bench/generate.js --db <archivo> [--sales 100000] [--products 10000] [--seed 20261207]
 *        [--years 3] [--batch 5000] [--skip-kardex]
 *
 * Distribución (determinista por semilla, sin Math.random):
 *   - líneas por venta: 5–30, media ≈ 15 (90 % entre 5 y 23; 10 % entre 26 y 30)
 *   - extras por línea: 0–3; opcionales por línea: 0–2; subopcionales por opcional: 1–2
 *   - 5 % de líneas en cortesía, 10 % de ventas con descuento, 30 % con propina, 2 % en cero
 *   - impuestos: IVA 19 %, INC 8 %, excluido; kardex: 1 DECREMENT por línea y por extra
 *   - fechas uniformes en `years` años desde 2027-01-01 (hora UTC, formato de Sequelize)
 *
 * No genera pagos, caja ni contabilidad (no se particionan en esta etapa y tienen FK a sesiones de caja).
 * Misma semilla y parámetros → mismos conteos y mismas sumas (ver resumen final).
 */
// Aislamiento antes de cualquier módulo de la app o de abrir SQLite (ver isolate.js).
require('./isolate').isolate({ requireDb: true })
const sqlite3 = require('sqlite3')
const fs = require('fs')
const path = require('path')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const flag = name => process.argv.includes(`--${name}`)
const DB = arg('db'); if (!DB) { console.error('falta --db'); process.exit(1) }
const SALES = Number(arg('sales', 100000)); const PRODUCTS = Number(arg('products', 10000))
const SEED = Number(arg('seed', 20261207)); const YEARS = Number(arg('years', 3)); const BATCH = Number(arg('batch', 5000))
const STORE = 'bench000-0000-4000-8000-000000000001'
const TENANT = `tenant_${STORE}`
const T = name => `"${TENANT}.${name}"`
const CONCLUDED = '8af09c0d-0705-4238-b3d5-527a7bfe023d'
const SPAN = YEARS * 365 * 86400

const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(new Error(`${e.message}\n${sql.slice(0, 400)}`)) : res()))
const all = (db, sql) => new Promise((res, rej) => db.all(sql, (e, r) => e ? rej(e) : res(r)))
const now = () => Number(process.hrtime.bigint()) / 1e6

// --- expresiones SQL deterministas -----------------------------------------------------------------
const H = (expr, salt = 0) => `(((${expr}) * 2654435761 + ${SEED + salt} * 40503) % 4294967296)`
const uuid = (h, mid, low) => `printf('%08x-%04x-4000-8000-%012x', ${h}, ${mid}, ${low})`
const LINES = `(CASE WHEN ${H('i', 1)} % 100 < 10 THEN 26 + ${H('i', 2)} % 5 ELSE 5 + ${H('i', 2)} % 19 END)`
const PROD = `(1 + ${H('i * 131 + j', 3)} % ${PRODUCTS})` // producto de la línea (i, j)
const QTY = `(1 + ${H('i * 131 + j', 4)} % 3)`
const FREE = `(CASE WHEN ${H('i * 131 + j', 5)} % 100 < 5 THEN 1 ELSE 0 END)`
const price = p => `(1000 + ${H(p, 6)} % 400 * 100)` // 1.000–40.900 COP, múltiplos de 100
const taxCode = p => `(CASE ${H(p, 7)} % 3 WHEN 0 THEN 'IVA_19' WHEN 1 THEN 'INC_8' ELSE 'EXCLUIDO' END)`
const taxRate = p => `(CASE ${H(p, 7)} % 3 WHEN 0 THEN 19 WHEN 1 THEN 8 ELSE 0 END)`
const productId = p => uuid(H(p, 8), 0, p)
const soldId = uuid(H('i * 131 + j', 9), 'j', 'i')
const cartId = uuid(H('i * 131 + j', 10), 'j + 256', 'i')
const saleId = uuid(H('i', 11), 0, 'i')
const REF = `('T-' || printf('%08d', ${H('i', 12)} % 100000000) || '-' || i)`
const CART_REF = `('REF-' || printf('%08x%08x', ${H('i', 13)}, i))`
const TS = `strftime('%Y-%m-%d %H:%M:%f +00:00', 1798761600 + i * ${SPAN} / ${SALES}, 'unixepoch')` // 2027-01-01T00:00:00Z
const EXTRAS = `(${H('i * 131 + j', 14)} % 4)`
const OPTIONALS = `(${H('i * 131 + j', 15)} % 3)`
const SUBS = `(1 + ${H('(i * 131 + j) * 7 + o', 16)} % 2)`
const DESC = "'Descripción del producto para el catálogo del punto de venta, con ingredientes, presentación y notas de preparación para cocina.'"

const wordsOf = p => `(CASE ${p} % 12 WHEN 0 THEN 'Hamburguesa' WHEN 1 THEN 'Pizza' WHEN 2 THEN 'Gaseosa' WHEN 3 THEN 'Jugo natural' WHEN 4 THEN 'Empanada' WHEN 5 THEN 'Arepa' WHEN 6 THEN 'Café' WHEN 7 THEN 'Ensalada' WHEN 8 THEN 'Perro caliente' WHEN 9 THEN 'Postre' WHEN 10 THEN 'Sándwich' ELSE 'Combo' END)`
const series = (name, col, to) => `${name}(${col}) AS (SELECT 1 UNION ALL SELECT ${col} + 1 FROM ${name} WHERE ${col} < ${to})`
const sales = (from, to) => `n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})`
const K = series('k', 'j', 30)
// base e impuesto por línea en pesos enteros (precio con impuesto incluido)
const LINE_GROSS = `(CASE WHEN ${FREE} = 1 THEN 0 ELSE ${price(PROD)} * ${QTY} END)`
const LINE_BASE = `(${LINE_GROSS} * 100 / (100 + ${taxRate(PROD)}))`

async function loadSchema (db) {
  const dir = path.join(__dirname, 'schema')
  const tenantSql = fs.readFileSync(path.join(dir, 'tenant-schema.sql'), 'utf8')
    .replaceAll('__TENANT_U__', TENANT.replaceAll('-', '_')).replaceAll('__TENANT__', TENANT)
  await exec(db, 'BEGIN;' + fs.readFileSync(path.join(dir, 'public-schema.sql'), 'utf8') + tenantSql + 'COMMIT;')
}

async function catalog (db) {
  const t0 = now()
  await exec(db, `BEGIN;
    INSERT INTO ${T('order_status_types')} (idStatus, name, state, active, priority) VALUES ('${CONCLUDED}', 'CONCLUIDA', 4, 1, 4), ('1a893877-8286-484b-bb48-f62e7cb511d2', 'RECHAZADA', 5, 1, 5);
    WITH RECURSIVE ${series('c', 'x', 50)} INSERT INTO ${T('category_products')} (carProId, idStore, pName, pState) SELECT ${uuid(H('x', 20), 1, 'x')}, '${STORE}', 'Categoría ' || x, 1 FROM c;
    COMMIT;`)
  const words = wordsOf('p')
  for (let from = 1; from <= PRODUCTS; from += 50000) {
    const to = Math.min(PRODUCTS, from + 49999)
    const P = `p(p) AS (SELECT ${from} UNION ALL SELECT p + 1 FROM p WHERE p < ${to})`
    await exec(db, `BEGIN;
      WITH RECURSIVE ${P} INSERT INTO ${T('product_models')} (pId, idStore, carProId, poPriority, stock, manageStock, minStock, previousStock, valueDelivery, pName, pCode, ProPrice, vat, taxCode, priceIncludesTax, itemType, ProDescription, pState, sTateLogistic, ProImage, ProHeight, free, ProLength, ProWeight, ProQuantity, ProBarCode, createdAt, updatedAt)
        SELECT ${productId('p')}, '${STORE}', ${uuid(H('1 + p % 50', 20), 1, '1 + p % 50')}, 1, 1000000, 1, 0, 1000000, 0, ${words} || ' ' || (${H('p', 21)} % 9973) || ' ref ' || p, 'GEN-' || printf('%07d', p), ${price('p')}, ${taxRate('p')}, ${taxCode('p')}, 1, 'PRODUCT', ${DESC}, 1, 0, 'img-product-' || ${productId('p')} || '-1796675929241-2ab7f913.webp', 1, 0, '1', '1', 1, printf('770%010d', p), '2026-12-01 00:00:00.000 +00:00', '2026-12-01 00:00:00.000 +00:00' FROM p;
      WITH RECURSIVE ${P}, e(x) AS (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3) INSERT INTO ${T('products_extras')} (exPid, pId, idStore, exState, extraName, extraPrice, manageStock, stock, previousStock, createdAt, updatedAt)
        SELECT ${uuid(H('p * 4 + x', 22), 'x', 'p')}, ${productId('p')}, '${STORE}', 1, 'Extra ' || x || ' de ' || p, 500 * x, 1, 1000000, 1000000, '2026-12-01 00:00:00.000 +00:00', '2026-12-01 00:00:00.000 +00:00' FROM p, e;
      WITH RECURSIVE ${P}, e(x) AS (SELECT 1 UNION ALL SELECT 2) INSERT INTO ${T('products_optional_extras')} (opExPid, pId, idStore, OptionalProName, code, numbersOptionalOnly, numbersOptionalMin, state, required, createdAt, updatedAt)
        SELECT ${uuid(H('p * 4 + x', 23), 'x', 'p')}, ${productId('p')}, '${STORE}', 'Opción ' || x, printf('c%08x%x', p, x), 1, 0, 1, 0, '2026-12-01 00:00:00.000 +00:00', '2026-12-01 00:00:00.000 +00:00' FROM p, e;
      WITH RECURSIVE ${P}, e(x) AS (SELECT 1 UNION ALL SELECT 2), s(y) AS (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3) INSERT INTO ${T('products_sub_optional_extras')} (opSubExPid, pId, idStore, opExPid, OptionalSubProName, exCodeOptionExtra, exCode, state, createdAt, updatedAt)
        SELECT ${uuid(H('(p * 4 + x) * 4 + y', 24), 'x * 16 + y', 'p')}, ${productId('p')}, '${STORE}', ${uuid(H('p * 4 + x', 23), 'x', 'p')}, 'Variante ' || y, printf('c%08x%x', p, x), printf('s%08x%x%x', p, x, y), 1, '2026-12-01 00:00:00.000 +00:00', '2026-12-01 00:00:00.000 +00:00' FROM p, e, s;
      COMMIT;`)
  }
  console.log(`catálogo: ${PRODUCTS} productos en ${((now() - t0) / 1000).toFixed(1)} s`)
}

function batchSql (from, to) {
  const N = sales(from, to)
  const lines = `FROM n, k WHERE j <= ${LINES}`
  const kardex = flag('skip-kardex') ? '' : `
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${T('stock_history')} (id, pId, delta, type, meta, createdAt, updatedAt, sourceDocType, sourceDocId)
      SELECT ${uuid(H('i * 131 + j', 30), 'j', 'i')}, ${productId(PROD)}, -${QTY}, 'DECREMENT', '{"requested":' || ${QTY} || '}', ${TS}, ${TS}, 'SALE', ${REF} ${lines};
    WITH RECURSIVE ${N}, ${K}, ${series('e', 'x', 3)} INSERT INTO ${T('stock_history')} (id, pId, delta, type, meta, createdAt, updatedAt, sourceDocType, sourceDocId)
      SELECT ${uuid(H('(i * 131 + j) * 4 + x', 31), 'j * 16 + x', 'i')}, ${uuid(H(`${PROD} * 4 + x`, 22), 'x', PROD)}, -${QTY}, 'DECREMENT', '{"requested":' || ${QTY} || '}', ${TS}, ${TS}, 'SALE', ${REF} FROM n, k, e WHERE j <= ${LINES} AND x <= ${EXTRAS};`

  return `BEGIN;
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${T('product_models_sold')} (pId, idStore, carProId, poPriority, stock, manageStock, minStock, previousStock, valueDelivery, pName, pCode, ProPrice, vat, taxCode, priceIncludesTax, itemType, ProDescription, pState, sTateLogistic, ProImage, ProHeight, free, ProLength, ProWeight, ProQuantity, ProBarCode, createdAt, updatedAt, optionalProductId, pCodeRef, taxRate, taxIncluded, taxBase, taxAmount, taxKind, taxAmountPerUnit, taxFamily, taxSource, discount)
      SELECT ${soldId}, '${STORE}', ${uuid(H(`1 + ${PROD} % 50`, 20), 1, `1 + ${PROD} % 50`)}, 1, 1000000, 1, 0, 1000000, 0, ${wordsOf(PROD)} || ' ' || (${H(PROD, 21)} % 9973) || ' ref ' || ${PROD}, 'GEN-' || printf('%07d', ${PROD}), ${price(PROD)}, ${taxRate(PROD)}, ${taxCode(PROD)}, 1, 'PRODUCT', ${DESC}, 1, 0, 'img-product-' || ${productId(PROD)} || '-1796675929241-2ab7f913.webp', 1, ${FREE}, '1', '1', ${QTY}, printf('770%010d', ${PROD}), ${TS}, ${TS}, ${productId(PROD)}, ${REF}, ${taxRate(PROD)}, 1, ${LINE_BASE}, ${LINE_GROSS} - ${LINE_BASE}, 'VAT', (${LINE_GROSS} - ${LINE_BASE}) / ${QTY}, 'IVA', 'PRODUCT', 0 ${lines};
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${T('shopping_carts')} (shoppingCartId, priceProduct, pId, idStore, shoppingCartRefCode, refCodePid, cantProducts, free, sState, createdAt, updatedAt)
      SELECT ${cartId}, CASE WHEN ${FREE} = 1 THEN 0 ELSE ${price(PROD)} END, ${soldId}, '${STORE}', ${CART_REF}, printf('%020x', i * 131 + j), ${QTY}, ${FREE}, 1, ${TS}, ${TS} ${lines};
    WITH RECURSIVE ${N}, ${K}, ${series('e', 'x', 3)} INSERT INTO ${T('products_extras_sold')} (exPid, pId, idStore, exState, extraName, required, extraPrice, manageStock, stock, previousStock, createdAt, updatedAt, originalExPid, pCodeRef, quantity)
      SELECT ${uuid(H('(i * 131 + j) * 4 + x', 17), 'j * 16 + x', 'i')}, ${soldId}, '${STORE}', 1, 'Extra ' || x || ' de ' || ${PROD}, 0, 500 * x, 1, 1000000, 1000000, ${TS}, ${TS}, ${uuid(H(`${PROD} * 4 + x`, 22), 'x', PROD)}, ${REF}, ${QTY} FROM n, k, e WHERE j <= ${LINES} AND x <= ${EXTRAS};
    WITH RECURSIVE ${N}, ${K}, ${series('q', 'o', 2)} INSERT INTO ${T('products_optional_extras_sold')} (opExPid, pId, idStore, OptionalProName, code, numbersOptionalOnly, numbersOptionalMin, state, required, createdAt, updatedAt, originalExtraId, pCodeRef)
      SELECT ${uuid(H('(i * 131 + j) * 4 + o', 18), 'j * 16 + o', 'i')}, ${soldId}, '${STORE}', 'Opción ' || o, printf('c%08x%x', ${PROD}, o), 1, 0, 1, 0, ${TS}, ${TS}, printf('c%08x%x', ${PROD}, o), ${REF} FROM n, k, q WHERE j <= ${LINES} AND o <= ${OPTIONALS};
    WITH RECURSIVE ${N}, ${K}, ${series('q', 'o', 2)}, ${series('u', 's', 2)} INSERT INTO ${T('products_sub_optional_extras_sold')} (opSubExPid, pId, idStore, opExPid, OptionalSubProName, exCodeOptionExtra, exCode, state, createdAt, updatedAt, optionalSubExtraId, pCodeRef)
      SELECT ${uuid(H('((i * 131 + j) * 4 + o) * 4 + s', 19), 'j * 16 + o * 4 + s', 'i')}, ${soldId}, '${STORE}', ${uuid(H('(i * 131 + j) * 4 + o', 18), 'j * 16 + o', 'i')}, 'Variante ' || s, printf('c%08x%x', ${PROD}, o), printf('s%08x%x%x', ${PROD}, o, s), 1, ${TS}, ${TS}, ${uuid(H(`(${PROD} * 4 + o) * 4 + s`, 24), 'o * 16 + s', PROD)}, ${REF} FROM n, k, q, u WHERE j <= ${LINES} AND o <= ${OPTIONALS} AND s <= ${SUBS};
    WITH RECURSIVE ${N}, ${K}, g(i, gross, tax, cnt) AS (SELECT i, sum(${LINE_GROSS}), sum(${LINE_GROSS} - ${LINE_BASE}), count(*) FROM n, k WHERE j <= ${LINES} GROUP BY i)
      INSERT INTO ${T('orders_statuses')} (stPId, idStatus, idStore, pSState, valueDelivery, discount, discountType, discountValue, discountAmount, netTotal, tip, change, shoppingCartRefCode, pCodeRef, totalProductsPrice, taxEngineVersion, taxIncludedTotal, taxAddedTotal, pickUp, channel, createdAt, updatedAt)
      SELECT ${saleId}, '${CONCLUDED}', '${STORE}', '1', 0, NULL,
        CASE WHEN ${H('i', 40)} % 10 = 0 THEN 'PERCENT' END, CASE WHEN ${H('i', 40)} % 10 = 0 THEN 10 END,
        CASE WHEN ${H('i', 41)} % 50 = 0 THEN gross WHEN ${H('i', 40)} % 10 = 0 THEN gross / 10 ELSE 0 END,
        CASE WHEN ${H('i', 41)} % 50 = 0 THEN 0 WHEN ${H('i', 40)} % 10 = 0 THEN gross - gross / 10 ELSE gross END,
        CASE WHEN ${H('i', 42)} % 10 < 3 THEN 2000 ELSE 0 END, 0, ${CART_REF}, ${REF}, gross, 1, tax, 0, 0, 1, ${TS}, ${TS} FROM g;
    WITH RECURSIVE ${N}, ${K} INSERT INTO ${T('sale_tax_lines')} (id, idStore, saleId, pCodeRef, taxCode, taxKind, rate, base, tax, lineCount, family, createdAt)
      SELECT ${uuid(H(`i * 4 + ${taxRate(PROD)}`, 43), taxRate(PROD), 'i')}, '${STORE}', ${saleId}, ${REF}, ${taxCode(PROD)}, 'VAT', ${taxRate(PROD)}, sum(${LINE_BASE}), sum(${LINE_GROSS} - ${LINE_BASE}), count(*), 'IVA', ${TS}
      FROM n, k WHERE j <= ${LINES} GROUP BY i, ${taxRate(PROD)};${kardex}
    COMMIT;`
}

async function main () {
  fs.mkdirSync(path.dirname(DB), { recursive: true })
  const fresh = !fs.existsSync(DB)
  const db = await new Promise((res, rej) => { const d = new sqlite3.Database(DB, e => e ? rej(e) : res(d)) })
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA cache_size=-1048576; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;')
  if (fresh) { await loadSchema(db); await catalog(db) }
  const done = (await all(db, `SELECT count(*) c FROM ${T('orders_statuses')}`))[0].c
  console.log(`node ${process.version}; ventas=${SALES} (ya hay ${done}) productos=${PRODUCTS} semilla=${SEED}`)
  const t0 = now()
  for (let from = done + 1; from <= SALES; from += BATCH) {
    const to = Math.min(SALES, from + BATCH - 1)
    await exec(db, batchSql(from, to))
    if (to % (BATCH * 20) === 0 || to === SALES) console.log(`  ${to} ventas, ${((now() - t0) / 1000).toFixed(0)} s`)
  }
  await exec(db, 'PRAGMA wal_checkpoint(TRUNCATE);')
  const summary = {}
  for (const t of ['orders_statuses', 'shopping_carts', 'product_models_sold', 'products_extras_sold', 'products_optional_extras_sold', 'products_sub_optional_extras_sold', 'sale_tax_lines', 'stock_history', 'product_models']) {
    summary[t] = (await all(db, `SELECT count(*) c FROM ${T(t)}`))[0].c
  }
  const sums = (await all(db, `SELECT sum(totalProductsPrice) gross, sum(netTotal) net, sum(taxIncludedTotal) tax, sum(tip) tip FROM ${T('orders_statuses')}`))[0]
  console.log(JSON.stringify({ rows: summary, sums, sizeMb: Math.round(fs.statSync(DB).size / 1048576) }))
  await new Promise(res => db.close(res))
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1) })
module.exports = { batchSql, T, STORE, TENANT, SALES, PRODUCTS, CONCLUDED }
