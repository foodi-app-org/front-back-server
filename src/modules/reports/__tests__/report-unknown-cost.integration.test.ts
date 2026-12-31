/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Costo desconocido, atribución del costo y cancelaciones cobradas en reportes y tablero, con ventas reales del POS.
 * Las ventas "antiguas" se imitan borrando su línea de costo: antes, lo vendido sin inventario no la dejaba.
 */
const STORE = 'store-uncosted-it'
const actor = { id: 'owner-unc', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(300_000)
jest.useFakeTimers({
  now: new Date('2026-05-04T10:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})
const FULL = { dashboard: ['read'], orders: ['read', 'create', 'update', 'approve'], finance: ['read', 'approve'], products: ['read', 'create', 'update', 'delete'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['create', 'read', 'update', 'approve'] }
const context = { restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: STORE, isOwner: true, permissions: FULL } }
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  ReportDataService: require('../../reports/infrastructure/data/report-data.service').ReportDataService,
  dashboard: Object.values(require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver') as Record<string, any>).find(v => v?.Query?.getDashboardSalesTrend)
})

describe('Costo desconocido y cancelaciones en reportes y tablero', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  let sessionId = '', cashId = '', supplierId = '', n = 0, date = 4
  /** Cada caso ocupa su propio día: los reportes se piden solo de ese día. */
  const newDay = () => { date++; const d = `2026-05-${String(date).padStart(2, '0')}`

 jest.setSystemTime(new Date(`${d}T20:30:00-05:00`))

 return d }
  const product = async (name: string, price: number, extra: Record<string, unknown> = {}) => String((await sandbox.db.models.Product.schema(t()).create({ pName: name, pCode: name, ProPrice: price, pState: 1, idStore: STORE, manageStock: false, stock: 0, taxCode: 'IVA_EXCLUIDO', priceIncludesTax: true, ...extra })).get('pId'))
  const addExtra = async (pId: string, price: number, manageStock = false) => String((await sandbox.db.models.ProductExtra.schema(t()).create({ pId, extraName: 'Queso', extraPrice: price, exState: 1, state: 1, manageStock, stock: 0, idStore: STORE })).get('exPid'))
  const sell = async (pId: string, qty: number, total: number, more: Record<string, unknown> = {}, extras: Array<{ exPid: string, price: number, quantity: number }> = []) => {
    const ref = `D-${++n}`
    const r = await lazy().orders.Mutation.registerSalesStore(null, { input: [{ pId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: qty, comments: '', dataOptional: [], dataExtra: extras.map(e => ({ pId, exPid: e.exPid, exState: 1, extraName: 'Queso', extraPrice: e.price, quantity: e.quantity, newExtraPrice: e.price * e.quantity })) }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cashId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }, ...more }, context)

    expect(r).toMatchObject({ success: true })

    return ref
  }
  const giveBack = async (ref: string, quantity: number, disposition = 'NO_STOCK') => {
    const line = (await lazy().refunds.preview(ref)).lines[0]

    return await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: line.shoppingCartId, quantity, disposition }], reason: 'Prueba', idempotencyKey: `ref-${ref}-${++n}` })
  }
  const report = async (id: string, day: string) => await new (lazy().ReportDataService)(t()).build(id, day, day, 'America/Bogota')
  const summaryOf = (r: { summary: Array<{ label: string, value: unknown }> }, label: RegExp) => r.summary.find(x => label.test(x.label))?.value
  const metrics = async (day: string, ids: string[]) => Object.fromEntries((await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: day, to: day, timezone: 'America/Bogota' }, metrics: ids }, context)).metrics.map((m: { id: string, value: number | null }) => [m.id, m.value]))
  const receive = async (unitId: string, qty: number, unitCost: string, unitType = 'PRODUCT') => {
    const r = await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: `receipt-${++n}-x`, input: { thirdPartyId: supplierId, lines: [{ unitType, unitId, qty, unitCost }] } }, context)

    expect(r).toMatchObject({ success: true })
  }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties } = lazy()

    supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Principal', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    cashId = (await cash.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 10 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-def', selectedPaymentMethodIds: [cashId] })).id
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  const repo = () => new (require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository').SequelizeDashboardCommercialRepository)(t())
  const bounds = (day: string) => ({ startAt: `${day}T05:00:00.000Z`, endAt: new Date(Date.parse(`${day}T05:00:00.000Z`) + 86_400_000).toISOString() })
  const rowOf = async (day: string, id: string, dimension = 'PRODUCT') =>
    (await repo().getProfitability(bounds(day), { dimension, order: 'PROFIT_DESC', limit: 50, offset: 0 })).rows.find((row: { id: string | null }) => row.id === id)
  const sheet = async (day: string, id: string) => await repo().getProductProfitability(bounds(day), id)
  /** La venta queda como las anteriores al cambio: sin su línea de costo. */
  const forgetCost = async (ref: string) => {
    const tables = await q('SELECT "name" FROM sqlite_master WHERE "type"=\'table\' AND "name" LIKE \'%sale_cost_line%\'')

    for (const { name } of tables) await sandbox.db.connect().query(`DELETE FROM "${String(name)}" WHERE "saleRef"=:ref`, { replacements: { ref } })
  }
  const recipe = async (dish: string, ingredientId: string, qty: number) => await new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE).save(dish, [{ ingredientId, qty }], actor.id)

  it('el costo del complemento se atribuye a su producto en la tabla, la ficha y la tendencia', async () => {
    const day = newDay(); const id = await product('Combo', 20000, { manageStock: true }); const exPid = await addExtra(id, 5000, true)

    await receive(id, 5, '8000'); await receive(exPid, 5, '3000', 'EXTRA')
    await sell(id, 1, 25000, {}, [{ exPid, price: 5000, quantity: 1 }])
    // 25.000 − (8.000 + 3.000) = 14.000 → 56 %; el costo unitario del producto sigue siendo 8.000.
    expect(await rowOf(day, id)).toMatchObject({ revenueExTax: 25000, cost: 11000, profit: 14000, marginPct: 56 })
    const view = await sheet(day, id)

    expect(view.history).toMatchObject({ cost: 11000, profit: 14000, marginPct: 56 })
    expect(view.unit).toMatchObject({ costSource: 'AVERAGE', cost: 8000 })
    expect(view.reasons.map((r: { code: string }) => r.code)).not.toContain('EXTRAS_COST_UNATTRIBUTED')
    const [point] = await repo().getProductProfitabilityTrend(id, [{ month: '2026-05', ...bounds(day) }])

    expect(point).toMatchObject({ cost: 11000, profit: 14000, marginPct: 56 })
  })

  it('plato con receta: la ficha usa el costo congelado de sus insumos', async () => {
    const day = newDay(); const dish = await product('Arepa rellena', 10000); const cheese = await product('Queso rallado', 1, { manageStock: true })

    await receive(cheese, 100, '1000'); await recipe(dish, cheese, 3); await sell(dish, 2, 20000)
    expect((await sheet(day, dish)).unit).toMatchObject({ costSource: 'SALES_HISTORY', cost: 3000, profit: 7000 })
  })

  it('venta antigua sin línea de costo: costo incompleto en tablero, tabla, categorías y P&G, aunque los insumos de otra venta la superen', async () => {
    const day = newDay(); const dish = await product('Bandeja', 10000); const rice = await product('Arroz crudo', 1, { manageStock: true })

    await receive(rice, 100, '500')
    await forgetCost(await sell(dish, 1, 10000))
    // Antes de la receta se vendió 1 sin costo; después 1 con 3 insumos: 1 plato sin costo, no 2 − 3 < 0.
    jest.setSystemTime(new Date(Date.now() + 3_600_000)); await recipe(dish, rice, 3); await sell(dish, 1, 10000)
    expect(await rowOf(day, dish)).toMatchObject({ units: 2, cost: null, profit: null, marginPct: null, unknownCostUnits: 1, verdict: 'UNKNOWN' })
    expect(await metrics(day, ['gross_profit', 'gross_margin', 'cogs'])).toEqual({ gross_profit: null, gross_margin: null, cogs: null })
    const profit = await report('financial.profit', day)

    expect(summaryOf(profit, /Margen bruto/)).toBe('No disponible')
    expect(summaryOf(profit, /incompleto/)).toBe('Sí: unidades vendidas sin costo registrado')
  })

  it('producto sin receta: faltan exactamente las unidades sin línea, con el estado actual gestionado', async () => {
    const day = newDay(); const id = await product('Gaseosa', 3000, { manageStock: true })

 await receive(id, 10, '1000')
    await forgetCost(await sell(id, 2, 6000)); await sell(id, 3, 9000)
    expect(await rowOf(day, id)).toMatchObject({ units: 5, cost: null, profit: null, unknownCostUnits: 2 })
  })

  it('ventas canceladas: la cobrada aparece una vez, en la fecha de su devolución y con su estado; una devolución normal no', async () => {
    const sold = newDay(); const id = await product('Torta', 50000); const ref = await sell(id, 1, 50000); const returned = await sell(id, 1, 50000)
    const cancelled = newDay()

    await lazy().cancellations.request({ saleReference: ref, reason: 'Error', idempotencyKey: `can-${ref}`, disposition: 'NO_STOCK', cashSessionId: sessionId })
    await giveBack(returned, 1)
    expect((await report('sales.cancelled', sold)).rows).toEqual([])
    expect((await report('sales.cancelled', cancelled)).rows).toEqual([{ code: ref, date: `${cancelled} 20:30:00`, status: 'Cancelada con devolución', total: 50000 }])
  })

  it('ventas por categoría: devolver un producto con IVA por fuera deja 0, no el impuesto en negativo', async () => {
    const day = newDay()

 await giveBack(await sell(await product('Cuaderno', 10000, { taxCode: 'IVA_19', priceIncludesTax: false }), 1, 11900), 1)
    expect((await repo().getSalesByCategory(bounds(day))).totalRevenue).toBe(0)
  })

  it('margen por producto: con 0 unidades netas el ingreso que queda no se pierde de la suma', async () => {
    newDay(); const id = await product('Bufanda', 10000); const cheap = await sell(id, 1, 8000, { discount: { type: 'PERCENT', value: 20 } })
    const day = newDay()

 await sell(id, 1, 10000); await giveBack(cheap, 1)
    const margin = await report('financial.productMargin', day)

    expect(margin.rows).toEqual([expect.objectContaining({ product: 'Bufanda', units: 0, revenue: 2000 })])
    expect(summaryOf(margin, /Ingreso neto/)).toBe(2000)
  })

  it('margen por producto: con ventas sin línea de costo el margen queda pendiente, aunque las netas igualen a las costeadas', async () => {
    const day = newDay(); const id = await product('Guante', 3000, { manageStock: true })

 await receive(id, 20, '1000')
    const row = async () => (await report('financial.productMargin', day)).rows.find((r: { product: string }) => r.product === 'Guante')

    await sell(id, 5, 15000)
    expect(await row()).toMatchObject({ units: 5, revenue: 15000, cost: 5000, margin: 10000, costStatus: 'Costeado' })
    const old = await sell(id, 5, 15000)

    await forgetCost(old)
    expect(await row()).toMatchObject({ units: 10, revenue: 30000, cost: null, margin: null, costStatus: 'Pendiente: costo incompleto' })
    await giveBack(old, 5)
    expect(await row()).toMatchObject({ units: 5, revenue: 15000, cost: null, costStatus: 'Pendiente: costo incompleto' })
  })

  it('movimientos y clientes: la fecha es la de la zona del reporte', async () => {
    const day = newDay()

 await receive(await product('Leche', 3000, { manageStock: true }), 2, '1000')
    const { rows } = await report('inventory.movements', day)

    expect(rows.map((row: { date: string }) => row.date)).toEqual([`${day} 20:30:00`])
  })
})
