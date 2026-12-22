/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Medición a escala (no corre en la suite): POS_LOTS_BENCH=1 npx jest inventory-lots.scale
 * Catálogo de POS_BENCH_PRODUCTS, historial de POS_BENCH_SALES ventas (un 5 % del producto medido) y 200.000 movimientos.
 */
const STORE = 'store-lots-scale'
const actor = { id: 'owner-scale', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const PRODUCTS = Number(process.env.POS_BENCH_PRODUCTS ?? 1_000_000)
const SALES = Number(process.env.POS_BENCH_SALES ?? 416_000)
const MOVEMENTS = Number(process.env.POS_BENCH_MOVEMENTS ?? 200_000)
const LOTS = 5000
const PRICE = 10000
const measured = process.env.POS_LOTS_BENCH === '1' ? describe : describe.skip

jest.setTimeout(1_200_000)

const inventory = () => require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers
const orders = () => require('@modules/status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
const cash = () => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
const tables = () => require('@modules/dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver')
const context = () => ({ restaurant: STORE, access: { idStore: STORE, isOwner: true, permissions: { finance: ['read'] } }, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

measured('Lotes a escala', () => {
  const db = () => sandbox.db.connect()
  const name = (table: string) => `"${sandbox.db.tenant}.${table}"`
  const run = async (query: string, replacements: Record<string, unknown> = {}) => await db().query(query, { replacements })
  const rows = async (query: string, replacements: Record<string, unknown> = {}) => await db().query(query, { replacements, type: 'SELECT' }) as Array<Record<string, any>>
  const columns = async (table: string) => (await rows(`SELECT "name" FROM pragma_table_info('${sandbox.db.tenant}.${table}')`)).map(row => String(row.name))
  const report: string[] = []
  const time = async <T>(label: string, work: () => Promise<T>): Promise<T> => {
    const samples: number[] = []; let last!: T

    for (let i = 0; i < 5; i++) { const at = performance.now()

 last = await work(); samples.push(performance.now() - at) }
    report.push(`${label}: primera ${samples[0].toFixed(0)} ms, mediana ${[...samples].sort((a, b) => a - b)[2].toFixed(0)} ms`)
    process.stderr.write(`PASO ${report[report.length - 1]}\n`)

    return last
  }
  const once = async <T>(label: string, work: () => Promise<T>): Promise<T> => { const at = performance.now(); const value = await work()

 report.push(`${label}: ${((performance.now() - at) / 1000).toFixed(1)} s`); process.stderr.write(`PASO ${report[report.length - 1]}\n`)

 return value }
  let methodId = '', sessionId = '', seq = 0
  const sell = async (pId: string, quantity: number, stockOrigin?: string) => {
    const [ref, total] = [`SC-${++seq}`, (PRICE * quantity).toFixed(2)]
    const result = await orders().Mutation.registerSalesStore(null, {
      input: [{ pId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [], stockOrigin }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `p-${ref}`, confirmed: true }
    }, context())

    if (!result.success) throw new Error(JSON.stringify(result).slice(0, 500))

    return ref
  }
  /** Copia una fila real N veces cambiando sus llaves: conserva los índices y el tamaño reales sin inventar columnas. */
  const clone = async (table: string, where: string, changes: Record<string, string>) => {
    const cols = await columns(table)

    await run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${SALES})
      INSERT INTO ${name(table)} (${cols.map(c => `"${c}"`).join(',')}) SELECT ${cols.map(c => changes[c] ?? `s."${c}"`).join(',')} FROM n CROSS JOIN ${name(table)} s WHERE ${where}`)
  }

  beforeAll(async () => {
    await sandbox.setup()
    const register = await cash().operations.saveRegister({ code: 'C', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    methodId = (await cash().financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash().operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 40 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [methodId] })).id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('mide migración, venta, ficha, kardex, reserva, reporte y rentabilidad', async () => {
    const product = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Medido', pCode: 'MED', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const cols = await columns('product_models')

    await once(`generar ${PRODUCTS} productos`, async () => await run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${PRODUCTS})
      INSERT INTO ${name('product_models')} (${cols.map(c => `"${c}"`).join(',')}) SELECT ${cols.map(c => c === 'pId' ? '\'p\'||i' : c === 'pName' ? '\'Producto \'||i' : c === 'pCode' ? '\'C\'||i' : c === 'stock' ? 'i%50' : `s."${c}"`).join(',')} FROM n CROSS JOIN ${name('product_models')} s WHERE s."pId"='${product}'`))
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261222100000-inventory-lots')
    const qi = db().getQueryInterface()

    await migration.down(qi, sandbox.db.tenant)
    await once(`migración con ${PRODUCTS} productos`, async () => { await migration.up(qi, sandbox.db.tenant) })
    const [mismatch] = await rows(`SELECT COUNT(*) AS "n" FROM ${name('product_models')} p LEFT JOIN ${name('inventory_lots')} l ON l."unitType"='PRODUCT' AND l."unitId"=CAST(p."pId" AS TEXT) WHERE p."stock">0 AND COALESCE(l."qtyOnHand",0)<>p."stock"`)

    expect(Number(mismatch.n)).toBe(0)

    await inventory().Mutation.registerInventoryEntry(null, { input: { idempotencyKey: 'seed-entry-1', unitId: product, origin: 'PRODUCTION', units: 5000, unitCost: '600' } }, context())
    const ref = await sell(product, 1)
    const [sale] = await rows(`SELECT "saleId","saleNo","partitionKey" FROM ${name('sale_index')} WHERE "pCodeRef"=:ref`, { ref })
    const key = String(sale.partitionKey).toLowerCase().replace('-', '_').replace(/^(\d{4})_?q/, '$1_q')
    const line = `sale_line_p_${key}`
    const base = 1_000_000
    // Una de cada 20 ventas es del producto medido; el resto se reparte en el catálogo.
    const pick = `CASE WHEN i%20=0 THEN '${product}' ELSE 'p'||(1+i%${PRODUCTS}) END`
    const at = 's."createdAtMs"-(i%7000000)*1000'

    await once(`generar ${SALES} ventas con su línea, costo y salida de lote`, async () => {
      await clone('sale_index', `s."saleId"='${sale.saleId}'`, { saleId: '\'s\'||i', pCodeRef: '\'B\'||i', saleNo: `${base}+i`, createdAtMs: at })
      await clone(`sale_p_${key}`, `s."saleId"='${sale.saleId}'`, { saleId: '\'s\'||i', pCodeRef: '\'B\'||i', saleNo: `${base}+i`, shoppingCartRefCode: '\'BC\'||i', createdAtMs: at })
      await clone(line, `s."saleNo"=${sale.saleNo}`, { lineNo: `${base}+i`, saleNo: `${base}+i`, lineId: '\'bl\'||i', refCodePid: '\'br\'||i', productId: pick })
      await clone(`sale_cost_line_p_${key}`, `s."saleId"='${sale.saleId}'`, { costNo: `${base}+i`, saleId: '\'s\'||i', saleRef: '\'B\'||i', unitId: pick, docRef: '\'bd\'||i' })
      await run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${LOTS})
        INSERT INTO ${name('inventory_lots')} ("id","idStore","unitType","unitId","origin","qtyInitial","qtyOnHand","blockedQty","unitCostMinor","receivedAtMs") SELECT 'l'||i,'${STORE}','PRODUCT','${product}',CASE WHEN i%2=0 THEN 'PURCHASE' ELSE 'PRODUCTION' END,100,0,0,50000,i FROM n`)
      await clone('inventory_lot_moves', `s."saleRef"='${ref}'`, { id: '\'bm\'||i', saleRef: '\'B\'||i', movementId: '\'bk\'||i', unitId: pick, lotId: `CASE WHEN i%20=0 THEN 'l'||(1+(i/20)%${LOTS}) ELSE COALESCE((SELECT z."id" FROM ${name('inventory_lots')} z WHERE z."unitType"='PRODUCT' AND z."unitId"='p'||(1+i%${PRODUCTS})),s."lotId") END`, atMs: 's."atMs"-(i%7000000)*1000' })
    })
    await run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${MOVEMENTS})
      INSERT INTO ${name('stock_history')} ("id","pId","delta","type","createdAt","updatedAt") SELECT 'b'||i,:product,0,'ADJUST',strftime('%Y-%m-%d %H:%M:%f',1700000000+i*60,'unixepoch')||' +00:00','2026-01-01' FROM n`, { product })
    await run('ANALYZE')

    await time('venta automática', async () => await sell(product, 3))
    await time('venta con origen elegido', async () => await sell(product, 3, 'GROUP:OWN'))
    await time('venta de un producto del catálogo', async () => await sell('p49', 1))
    await time('lotes de la ficha (5.000 lotes)', async () => await inventory().Query.inventoryLots(null, { unitId: product }, context()))
    await time('movimientos (200.000)', async () => await inventory().Query.inventoryMovements(null, { unitId: product, first: 20 }, context()))
    const [from, to] = [new Date(Date.now() - 90 * 86_400_000).toISOString(), new Date(Date.now() + 86_400_000).toISOString()]
    const origin = await time('reporte por origen, 90 días', async () => await inventory().Query.inventoryOriginReport(null, { from, to }, context()))

    expect(origin.rows.reduce((sum: number, row: any) => sum + Number(row.sold), 0)).toBeGreaterThan(SALES * 0.9)
    const resolver = Object.values(tables() as Record<string, any>).find(v => v?.Query?.getProductOriginProfitability)
    const args = resolver.Query.getProductOriginProfitability
    const outcome = await time('rentabilidad por origen, 90 días', async () => await args(null, { productId: product, range: { preset: 'last90' }, startAt: from, endAt: to }, context()).catch((error: Error) => ({ error: error.message })))

    report.push(`rentabilidad: ${JSON.stringify(outcome).slice(0, 300)}`)
    const { runAccountingDiagnostics } = require('@modules/accounting/infrastructure/accounting-integrity')

    await once('diagnóstico contable completo', async () => await runAccountingDiagnostics(db(), { schema: sandbox.db.tenant, idStore: STORE }))
    for (const [label, query] of [
      ['lotes abiertos', `SELECT "id" FROM ${name('inventory_lots')} WHERE "unitType"='PRODUCT' AND "unitId"='${product}' AND "qtyOnHand">0 ORDER BY "receivedAtMs"`],
      ['apartado por lote', `SELECT "lotId",SUM("qty") FROM ${name('inventory_lot_allocations')} WHERE "lotId" IN ('l1','l2') GROUP BY "lotId"`],
      ['ventas por lote', `SELECT "lotId",SUM("qty") FROM ${name('inventory_lot_moves')} WHERE "saleRef" IN ('B20','B40') AND "unitType"='PRODUCT' AND "unitId"='${product}' GROUP BY "lotId"`]
    ]) report.push(`plan ${label}: ${(await rows(`EXPLAIN QUERY PLAN ${query}`)).map(row => String(row.detail).replace(/tenant_[^.]*\./g, '')).join(' | ')}`)
    const [pages] = await rows('SELECT page_count*page_size/1048576 AS "mb" FROM pragma_page_count(),pragma_page_size()')

    report.push(`base: ${pages.mb} MB · memoria del proceso: ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB`)
    process.stderr.write(`\n${report.map(entry => `ESCALA ${entry}`).join('\n')}\n`)
  })
})
