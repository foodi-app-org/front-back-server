/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Ganancia de HOY contra cada evento financiero, por el camino real (sin sembrar tablas). Cada caso ocurre en su propio
 * día. Lo esperado va escrito a mano, en pesos, y después de cada evento se exige que coincidan al centavo:
 *   ventas de hoy = resumen = tendencia (preset `day`, por hora) = libro
 *   ganancia de hoy = ventas sin impuestos + domicilio del comercio − costo = utilidad bruta del estado de resultados
 */
const STORE = 'store-today-profit-it'
const actor = { id: 'owner-tp', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(300_000)
jest.useFakeTimers({
  now: new Date('2026-03-02T09:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const FULL = { dashboard: ['read'], orders: ['read', 'create', 'update', 'approve'], finance: ['read', 'approve', 'create', 'update'], products: ['read', 'create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['create', 'update', 'approve'], expenses: ['read', 'create', 'update', 'approve'] }
const context = {
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: FULL }
}
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  supervisor: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-tp', storeId: STORE }).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  inventory: require('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers,
  expenses: require('../../expenses/interfaces/graphql/resolvers/expenses.resolver').expensesResolvers,
  reports: require('../../reports/interfaces/graphql/resolvers/reports.resolver').reportsResolvers,
  sales: require('../../sales/interfaces/graphql/resolvers/sales.resolver').default ?? require('../../sales/interfaces/graphql/resolvers/sales.resolver').salesResolvers,
  delivery: require('../../delivery/main/factories/delivery-services.factory').DeliveryServicesTenantFactory(STORE),
  recipes: new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE),
  pending: require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE),
  dashboard: require('../interfaces/graphql/resolvers/dashboard-commercial.resolver').dashboardCommercialResolvers
})

interface Figures { sales: number, tax: number, cost: number | null, profit: number | null }
interface Line { p: string, qty: number, extras?: number, free?: boolean }

describe('Ganancia de hoy: todos los eventos financieros', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const ids: Record<string, string> = {}
  let supplierId = '', cashId = '', transferId = '', sessionId = '', n = 0
  let day = '2026-03-02'
  /** Empieza un día nuevo sin movimientos. */
  const newDay = (hour = '10:00') => {
    const next = new Date(`${day}T12:00:00Z`)

 next.setUTCDate(next.getUTCDate() + 1)
    day = next.toISOString().slice(0, 10)
    clock(hour)
  }
  const clock = (time: string) => { jest.setSystemTime(new Date(`${day}T${time}:00-05:00`)) }
  const ledger = async () => {
    const rows = await q(`SELECT a."code" AS code, SUM(l."debitMinor" - l."creditMinor") AS net FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE e."idStore"=:s AND e."accountingDate"=:day GROUP BY a."code"`, { s: STORE, day })
    const net = Object.fromEntries(rows.map(row => [String(row.code), Number(row.net) / 100]))

    return (code: string) => net[code] ?? 0
  }
  const round = (value: number) => Math.round(value * 100) / 100 + 0
  /** Todas las pantallas y reportes que hablan del día, comparados entre sí y contra lo escrito a mano. */
  const expectToday = async (expected: Figures, delivery = 0, hourly = true) => {
    const { dashboard, sales, reports } = lazy()
    const trend = await dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day', granularity: 'hour' }, metrics: ['net_sales', 'tax_collected', 'revenue_ex_tax', 'net_cogs', 'gross_profit', 'gross_margin', 'delivery_income'] }, context)
    const metric = Object.fromEntries((trend.metrics as Array<{ id: string, value: number | null }>).map(m => [m.id, m.value]))

    expect({ sales: metric.net_sales, tax: metric.tax_collected, cost: metric.net_cogs, profit: metric.gross_profit }).toEqual(expected)
    expect(metric.delivery_income).toBe(delivery)
    expect(metric.revenue_ex_tax).toBe(round(expected.sales - expected.tax))
    // La serie por hora suma el total (la mini gráfica termina en la cifra).
    const hours = (trend.points as Array<{ status: string, metrics: Array<{ id: string, value: number | null }> }>).filter(p => p.status !== 'future')
      .map(p => p.metrics.find(m => m.id === 'gross_profit')?.value ?? null)

    if (expected.profit !== null && hourly) expect(round(hours.reduce<number>((a, v) => a + (v ?? 0), 0))).toBe(expected.profit)
    // Ventas del día y resumen.
    expect((await sales.Query.getSalesAmountToday(null, {}, context)).total).toBe(expected.sales)
    const summary = await dashboard.Query.getDashboardSummary(null, { filter: { preset: 'day' } }, context)

    expect([summary.revenue.value, summary.revenueExcludingTax.value]).toEqual([expected.sales, round(expected.sales - expected.tax)])
    // Libro y estado de resultados del mismo día.
    const at = await ledger()

    expect(round(-(at('4135') + at('4175')))).toBe(round(expected.sales - expected.tax))
    const pl = await reports.Query.profitAndLoss(null, { from: day, to: day }, context)

    if (expected.cost !== null) {
      expect(at('6135')).toBe(expected.cost)
      expect(Number(pl.grossProfit)).toBe(expected.profit)
      if (pl.grossMargin != null) expect(metric.gross_margin).toBe(Number(pl.grossMargin))
      if (Number(pl.netRevenue) < 0) expect([metric.gross_margin, pl.grossMargin]).toEqual([null, null])
      expect(pl.incompleteReasons).toEqual([])
    } else expect(pl.incompleteReasons).not.toEqual([])

    return { trend, pl }
  }
  const newProduct = async (key: string, price: number, taxCode: string, managed = true, extraPrice?: number) => {
    const row = await sandbox.db.models.Product.schema(t()).create({ pName: key, pCode: key, ProPrice: price, pState: 1, idStore: STORE, manageStock: managed, stock: 0, taxCode, priceIncludesTax: true })

    ids[key] = String(row.get('pId'))
    if (extraPrice !== undefined) {
      const extra = await sandbox.db.models.ProductExtra.schema(t()).create({ pId: ids[key], extraName: `Extra ${key}`, extraPrice, exState: 1, state: 1, manageStock: true, stock: 0, idStore: STORE })

      ids[`${key}+`] = String(extra.get('exPid'))
    }
  }
  const buy = async (p: string, qty: number, unitPrice: string, taxCode: string, extra = false) => {
    const r = await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `tp-buy-${++n}-key`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: String(5000 + n), issueDate: day, dueDate: '2026-12-30',
      lines: [{ unitType: extra ? 'EXTRA' : 'PRODUCT', unitId: ids[p], qty, unitPrice, taxCode, destination: taxCode === 'IVA_19' ? 'TAXED' : 'EXCLUDED' }] } }, context)

    expect(r).toMatchObject({ success: true })

    return r.invoice
  }
  const prices: Record<string, number> = {}
  const sell = async (lines: Line[], due: number, extra: Record<string, unknown> = {}, cash = false) => {
    const ref = `TP-${++n}`
    const tendered = Number(extra.tendered ?? due)

 delete extra.tendered
    const merchandise = due - Number(extra.tip ?? 0) - Number(extra.valueDelivery ?? 0)
    const input = {
      input: lines.map((l, i) => ({ pId: ids[l.p], shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}-${i}`, cantProducts: l.qty, comments: '', dataOptional: [], ...(l.free ? { free: true } : {}),
        dataExtra: l.extras ? [{ pId: ids[l.p], exPid: ids[`${l.p}+`], exState: 1, extraName: `Extra ${l.p}`, extraPrice: prices[`${l.p}+`], quantity: l.extras, newExtraPrice: prices[`${l.p}+`] * l.extras }] : [] })),
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cash ? cashId : transferId, cashSessionId: sessionId, change: tendered - due, tip: 0, valueDelivery: 0, totalProductsPrice: merchandise,
      paymentInput: { methodId: cash ? cashId : transferId, amountApplied: due.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, ...(cash ? { cashTendered: tendered.toFixed(2), expectedChange: (tendered - due).toFixed(2) } : { authorizationReference: `T-${ref}` }) },
      ...extra
    }
    const r = await lazy().orders.Mutation.registerSalesStore(null, input, context)

    expect({ success: r.success, message: r.success ? '' : r.message, errors: r.success ? [] : r.errors }).toEqual({ success: true, message: '', errors: [] })

    return { ref, input }
  }
  const refund = async (ref: string, qty: number, disposition: 'RESTOCK' | 'NO_STOCK' | 'DAMAGED', options: { confirm?: boolean, cash?: boolean, line?: number } = {}) => {
    const { refunds, supervisor } = lazy(); const key = `ref-${ref}-${++n}`
    const preview = await refunds.preview(ref)
    const done = await refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[options.line ?? 0].shoppingCartId, quantity: qty, disposition }], reason: 'Prueba', idempotencyKey: key })

    if (options.confirm === false || options.cash) return done

    return await supervisor.confirmExternal({ refundId: done.id, externalReference: `X-${key}`, externallyVerified: true, idempotencyKey: `${key}-ok` })
  }
  const receive = async (p: string, qty: number, unitCost: string) => {
    const r = await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: `tp-rec-${++n}-key`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: ids[p], qty, unitCost }] } }, context)

    expect(r).toMatchObject({ success: true })

    return r.receipt
  }
  const invoice = async (receipt: { lines: Array<{ id: string }> }, qty: number, unitPrice: string) => {
    const r = await lazy().purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: `tp-inv-${++n}-key`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: String(7000 + n), issueDate: day, dueDate: '2026-12-30',
      lines: [{ receiptLineId: receipt.lines[0].id, qty, unitPrice, taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)

    expect(r).toMatchObject({ success: true })

    return r.invoice
  }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties } = lazy()

    supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Principal', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashId = methods.find((m: { financialKind: string }) => m.financialKind === 'CASH').payId
    transferId = methods.find((m: { financialKind: string }) => m.financialKind === 'BANK_TRANSFER').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 10 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'open-tp', selectedPaymentMethodIds: [cashId, transferId] })).id
    // Camisa: 11.900 con IVA (10.000 sin él), costo 6.000. Pan: 5.000 sin impuesto, costo 2.000, con complemento de 1.000 (costo 400).
    await newProduct('Camisa', 11900, 'IVA_19'); await newProduct('Pan', 5000, 'IVA_EXCLUIDO', true, 1000); prices['Pan+'] = 1000
    await newProduct('Bolsa', 0, 'INC_BOLSA', false); await newProduct('Servicio', 8000, 'IVA_EXCLUIDO', false)
    await newProduct('Arroz', 3000, 'IVA_EXCLUIDO'); await newProduct('Bandeja', 20000, 'IVA_EXCLUIDO', false)
    await buy('Camisa', 100, '6000', 'IVA_19'); await buy('Pan', 100, '2000', 'IVA_EXCLUIDO'); await buy('Pan+', 50, '400', 'IVA_EXCLUIDO', true); await buy('Arroz', 100, '1000', 'IVA_EXCLUIDO')
    await lazy().recipes.save(ids.Bandeja, [{ ingredientId: ids.Arroz, qty: 3 }], actor.id)
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('01 día sin movimientos: cero, no vacío', async () => { newDay(); await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 }) })

  it('02 venta con IVA: la ganancia no incluye el impuesto', async () => { newDay(); await sell([{ p: 'Camisa', qty: 2 }], 23800); await expectToday({ sales: 23800, tax: 3800, cost: 12000, profit: 8000 }) })

  it('03 descuento porcentual y descuento en pesos bajan la ganancia, no el costo', async () => {
    newDay()
    await sell([{ p: 'Pan', qty: 2 }], 9000, { discount: { type: 'PERCENT', value: 10 } }); await expectToday({ sales: 9000, tax: 0, cost: 4000, profit: 5000 })
    await sell([{ p: 'Pan', qty: 1 }], 4300, { discount: { type: 'AMOUNT', value: 700 } }); await expectToday({ sales: 13300, tax: 0, cost: 6000, profit: 7300 })
  })

  it('04 venta por debajo del costo: ganancia negativa', async () => { newDay(); await sell([{ p: 'Pan', qty: 1 }], 1000, { discount: { type: 'AMOUNT', value: 4000 } }); await expectToday({ sales: 1000, tax: 0, cost: 2000, profit: -1000 }) })

  it('05 cortesía: sale su costo sin ingreso', async () => { newDay(); await sell([{ p: 'Camisa', qty: 1 }, { p: 'Pan', qty: 1, free: true }], 11900); await expectToday({ sales: 11900, tax: 1900, cost: 8000, profit: 2000 }) })

  it('06 complemento: suma su precio y su costo', async () => { newDay(); await sell([{ p: 'Pan', qty: 1, extras: 2 }], 7000); await expectToday({ sales: 7000, tax: 0, cost: 2800, profit: 4200 }) })

  it('07 plato con receta: su costo es el de los insumos', async () => { newDay(); await sell([{ p: 'Bandeja', qty: 2 }], 40000); await expectToday({ sales: 40000, tax: 0, cost: 6000, profit: 34000 }) })

  it('08 propina: no es venta ni ganancia', async () => { newDay(); await sell([{ p: 'Pan', qty: 1 }], 6000, { tip: 1000 }); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 }) })

  it('09 domicilio de un tercero: no cuenta; domicilio del comercio: suma a la ganancia, no a las ventas de productos', async () => {
    newDay()
    const third = await lazy().delivery.createMethod.execute({ code: 'DOMI', name: 'Domiciliario', mode: 'THIRD_PARTY_COLLECTED', defaultFeeMinor: null, allowFeeOverride: true, active: true }, actor.id)

    await sell([{ p: 'Pan', qty: 1 }], 11000, { valueDelivery: 6000, delivery: { methodId: third.id, customerFee: '6000.00', providerName: 'Moto', expectedRevision: third.revision }, expectedCheckoutTotal: '11000.00' })
    await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 })
    const own = await lazy().delivery.createMethod.execute({ code: 'PROPIO', name: 'Propio', mode: 'MERCHANT', defaultFeeMinor: null, allowFeeOverride: true, active: true }, actor.id)

    await sell([{ p: 'Pan', qty: 1 }], 9000, { valueDelivery: 4000, delivery: { methodId: own.id, customerFee: '4000.00', expectedRevision: own.revision }, expectedCheckoutTotal: '9000.00' })
    await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 10000 }, 4000)
  })

  it('10 efectivo con vueltas: cuenta la venta, no lo recibido', async () => { newDay(); await sell([{ p: 'Pan', qty: 2 }], 10000, { tendered: 50000 }, true); await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 6000 }) })

  it('11 devolución parcial el mismo día, con reingreso: baja venta, impuesto y costo', async () => {
    newDay(); const { ref } = await sell([{ p: 'Camisa', qty: 3 }], 35700)

 clock('12:00')
    await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 23800, tax: 3800, cost: 12000, profit: 8000 })
  })

  it('12 devolución con descuento: devuelve lo que se cobró, no el precio de lista', async () => {
    newDay(); const { ref } = await sell([{ p: 'Pan', qty: 2 }], 8000, { discount: { type: 'PERCENT', value: 20 } })

    await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 4000, tax: 0, cost: 2000, profit: 2000 })
  })

  it('13 devolución de mercancía dañada: el costo no se recupera', async () => {
    newDay(); const { ref } = await sell([{ p: 'Pan', qty: 2 }], 10000)

    await refund(ref, 1, 'DAMAGED'); await expectToday({ sales: 5000, tax: 0, cost: 4000, profit: 1000 })
  })

  it('14 devolución hoy de una venta de ayer: resta hoy y no cambia ayer', async () => {
    newDay(); const { ref } = await sell([{ p: 'Pan', qty: 2 }], 10000)

 await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 6000 })
    newDay(); await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: -5000, tax: 0, cost: -2000, profit: -3000 })
    const yesterday = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day', referenceDate: new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10) }, metrics: ['gross_profit'] }, context)

    expect(yesterday.metrics[0].value).toBe(6000)
  })

  it('15 devolución por transferencia: no cuenta hasta confirmarla, y anulada no cuenta nunca', async () => {
    newDay(); const { ref } = await sell([{ p: 'Pan', qty: 3 }], 15000); const all = { sales: 15000, tax: 0, cost: 6000, profit: 9000 }
    const rejected = await refund(ref, 1, 'RESTOCK', { confirm: false })

 await expectToday(all)
    await lazy().supervisor.cancel({ refundId: rejected.id, reason: 'Rechazada', idempotencyKey: `cancel-${rejected.id}` }); await expectToday(all)
    await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 6000 })
  })

  it('16 cancelación total en efectivo: el día vuelve a como estaba', async () => {
    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000); const { ref } = await sell([{ p: 'Camisa', qty: 1 }], 11900, {}, true)

    await lazy().cancellations.request({ saleReference: ref, reason: 'Desiste', idempotencyKey: `can-${ref}`, disposition: 'RESTOCK', cashSessionId: sessionId, lineDispositions: [] })
    await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 })
  })

  it('17 el mismo cobro repetido no suma dos veces', async () => {
    newDay(); const { input } = await sell([{ p: 'Pan', qty: 1 }], 5000)

    expect(await lazy().orders.Mutation.registerSalesStore(null, input, context)).toMatchObject({ success: true }); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 })
  })

  it('18 un pedido en espera no es venta', async () => {
    newDay(); await lazy().pending.save({ id: '00000000-0000-4000-8000-000000000018', ticket: 'E-18', itemCount: 1, total: '5000', itemsSummary: 'Pan', snapshot: JSON.stringify({ values: {}, products: [{ pId: ids.Pan, pName: 'Pan', ProQuantity: 1, ProPrice: 5000, dataExtra: [] }] }) }, actor.id)
    await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 })
    await lazy().pending.setStatus('00000000-0000-4000-8000-000000000018', 'CANCELLED', actor.id)
  })

  it('19 corte del día: 23:59 es de hoy y 00:01 de mañana', async () => {
    newDay('23:59'); await sell([{ p: 'Pan', qty: 1 }], 5000); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 })
    newDay('00:01'); await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 }); await sell([{ p: 'Pan', qty: 2 }], 10000); await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 6000 })
  })

  it('20 comprar más caro al proveedor: no es gasto de hoy, pero lo que se venda después cuesta el nuevo promedio', async () => {
    newDay(); await newProduct('Café', 10000, 'IVA_EXCLUIDO'); await buy('Café', 10, '3000', 'IVA_EXCLUIDO'); await sell([{ p: 'Café', qty: 5 }], 50000)
    await expectToday({ sales: 50000, tax: 0, cost: 15000, profit: 35000 })
    await buy('Café', 5, '5000', 'IVA_EXCLUIDO'); await expectToday({ sales: 50000, tax: 0, cost: 15000, profit: 35000 })
    // Quedan 5 a 3.000 y entran 5 a 5.000: promedio 4.000.
    await sell([{ p: 'Café', qty: 1 }], 10000); await expectToday({ sales: 60000, tax: 0, cost: 19000, profit: 41000 })
  })

  it('21 IVA de compra no descontable: es parte del costo', async () => {
    newDay(); await newProduct('Cuaderno', 10000, 'IVA_EXCLUIDO')
    const r = await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: 'tp-nonrec-key', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '9021', issueDate: day, dueDate: '2026-12-30', lines: [{ unitType: 'PRODUCT', unitId: ids.Cuaderno, qty: 10, unitPrice: '1000', taxCode: 'IVA_19', destination: 'EXCLUDED' }] } }, context)

    expect(r).toMatchObject({ success: true }); await sell([{ p: 'Cuaderno', qty: 1 }], 10000); await expectToday({ sales: 10000, tax: 0, cost: 1190, profit: 8810 })
  })

  it('22 la factura del proveedor llega más cara y parte ya se vendió: la diferencia baja la ganancia de hoy', async () => {
    newDay(); await newProduct('Vino', 50000, 'IVA_EXCLUIDO'); const receipt = await receive('Vino', 10, '20000')

    await sell([{ p: 'Vino', qty: 4 }], 200000); await expectToday({ sales: 200000, tax: 0, cost: 80000, profit: 120000 })
    // Facturado a 23.000: 3.000 × 4 ya vendidas = 12.000 al costo de hoy; el resto ajusta el inventario.
    const bill = await invoice(receipt, 10, '23000')

 await expectToday({ sales: 200000, tax: 0, cost: 92000, profit: 108000 })
    await sell([{ p: 'Vino', qty: 1 }], 50000); await expectToday({ sales: 250000, tax: 0, cost: 115000, profit: 135000 })
    expect(bill.id).toBeTruthy()
  })

  it('23 la factura llega más barata otro día: sube la ganancia del día de la factura', async () => {
    newDay(); await newProduct('Queso', 30000, 'IVA_EXCLUIDO'); const receipt = await receive('Queso', 10, '10000')

 await sell([{ p: 'Queso', qty: 10 }], 300000)
    await expectToday({ sales: 300000, tax: 0, cost: 100000, profit: 200000 })
    newDay(); const bill = await invoice(receipt, 10, '9000')

 await expectToday({ sales: 0, tax: 0, cost: -10000, profit: 10000 })
    newDay(); expect(await lazy().purchases.Mutation.voidSupplierInvoice(null, { id: bill.id, reason: 'Error de digitación' }, context)).toMatchObject({ success: true })
    await expectToday({ sales: 0, tax: 0, cost: 10000, profit: -10000 })
  })

  it('24 nota crédito y devolución al proveedor: la diferencia de costo al agotar existencias va a la ganancia', async () => {
    newDay(); await newProduct('Aceite', 20000, 'IVA_EXCLUIDO'); await buy('Aceite', 10, '8000', 'IVA_EXCLUIDO'); const second = await buy('Aceite', 10, '10000', 'IVA_EXCLUIDO')

    await sell([{ p: 'Aceite', qty: 10 }], 200000); await expectToday({ sales: 200000, tax: 0, cost: 90000, profit: 110000 })
    // Quedan 10 a 9.000 y se devuelven las 10 compradas a 10.000: 10.000 menos de costo.
    expect(await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'tp-nc-24-key', input: { invoiceId: second.id, docNumber: 'NC-24', issueDate: day, reason: 'Devolución', lines: [{ invoiceLineId: second.lines[0].id, qty: 10 }] } }, context)).toMatchObject({ success: true })
    await expectToday({ sales: 200000, tax: 0, cost: 80000, profit: 120000 })
    await newProduct('Sal', 5000, 'IVA_EXCLUIDO'); await receive('Sal', 5, '1000'); const receipt = await receive('Sal', 5, '2000')

 await sell([{ p: 'Sal', qty: 5 }], 25000)
    await expectToday({ sales: 225000, tax: 0, cost: 87500, profit: 137500 })
    expect(await lazy().purchases.Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'tp-ret-24-key', receiptLineId: receipt.lines[0].id, qty: 5, reason: 'Vencida' }, context)).toMatchObject({ success: true })
    await expectToday({ sales: 225000, tax: 0, cost: 85000, profit: 140000 })
  })

  it('25 gastos, pagos al proveedor y mermas no son costo de lo vendido', async () => {
    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000); const same = { sales: 5000, tax: 0, cost: 2000, profit: 3000 }
    const bill = await buy('Pan', 10, '2000', 'IVA_EXCLUIDO')

 await expectToday(same)
    expect(await lazy().purchases.Mutation.paySupplier(null, { idempotencyKey: 'tp-pay-25-key', input: { thirdPartyId: supplierId, method: 'BANK', amount: '20000', reference: 'B-25', applications: [{ invoiceId: bill.id, amount: '20000' }] } }, context)).toMatchObject({ success: true }); await expectToday(same)
    const [row] = await q(`SELECT "stock" FROM "${t()}.product_models" WHERE "pId"=:id`, { id: ids.Pan })

    await lazy().inventory.Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: ids.Pan, targetStock: Number(row.stock) - 1, reason: 'Se cayó' } }, context); await expectToday(same)
    await lazy().cash.operations.move({ sessionId, type: 'EXPENSE', amount: '1000.00', reason: 'Bolsas', reference: 'R-25', idempotencyKey: 'tp-exp-25' }); await expectToday(same)
  })

  it('26 cambiar el precio de venta después no toca lo ya vendido', async () => {
    newDay(); await newProduct('Té', 4000, 'IVA_EXCLUIDO'); await buy('Té', 10, '1500', 'IVA_EXCLUIDO'); await sell([{ p: 'Té', qty: 1 }], 4000)
    await sandbox.db.models.Product.schema(t()).update({ ProPrice: 9000 }, { where: { pId: ids['Té'] } }); await expectToday({ sales: 4000, tax: 0, cost: 1500, profit: 2500 })
  })

  it('27 vendido sin costo registrado: no se inventa ganancia y el estado de resultados también lo avisa', async () => {
    newDay(); await sell([{ p: 'Servicio', qty: 1 }], 8000); await sell([{ p: 'Pan', qty: 1 }], 5000)
    const { trend } = await expectToday({ sales: 13000, tax: 0, cost: null, profit: null })

    expect(trend.coverage).toMatchObject({ soldUnits: 2, unknownCostUnits: 1 })
  })

  it('29 existencias sin costo: la venta anulada el mismo día no deja nada pendiente; devuelta otro día, sí', async () => {
    newDay(); const row = await sandbox.db.models.Product.schema(t()).create({ pName: 'Viejo', pCode: 'Viejo', ProPrice: 6000, pState: 1, idStore: STORE, manageStock: true, stock: 20, taxCode: 'IVA_EXCLUIDO', priceIncludesTax: true })

 ids.Viejo = String(row.get('pId'))
    await sell([{ p: 'Pan', qty: 1 }], 5000); const first = await sell([{ p: 'Viejo', qty: 1 }], 6000)

 await expectToday({ sales: 11000, tax: 0, cost: null, profit: null })
    await refund(first.ref, 1, 'RESTOCK'); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 }, 0, false)
    const second = await sell([{ p: 'Viejo', qty: 1 }], 6000)

    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000); await refund(second.ref, 1, 'RESTOCK'); await expectToday({ sales: -1000, tax: 0, cost: null, profit: null })
  })

  it('41 sin costo: devolver hoy la de ayer no compensa la que se vendió hoy (pudieron costar distinto)', async () => {
    newDay(); const old = await sell([{ p: 'Viejo', qty: 1 }], 6000)

    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000); await sell([{ p: 'Viejo', qty: 1 }], 6000); await refund(old.ref, 1, 'RESTOCK')
    await expectToday({ sales: 5000, tax: 0, cost: null, profit: null })
  })

  it('42 venta sin costo anulada: el neto se conoce, pero el costo bruto y la cobertura siguen avisando', async () => {
    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000); const { ref } = await sell([{ p: 'Viejo', qty: 1 }], 6000)

 await refund(ref, 1, 'RESTOCK')
    const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day' }, metrics: ['gross_profit', 'cogs', 'cost_recovered_by_refunds', 'net_cogs', 'net_cogs_known'] }, context)

    expect(trend.metrics.map((m: { value: number | null }) => m.value)).toEqual([3000, null, null, 2000, 2000]); expect(trend.coverage).toMatchObject({ soldUnits: 2, unknownCostUnits: 1 })
  })

  it('43 registrar el costo después de vender no inventa el de lo ya vendido', async () => {
    newDay(); const row = await sandbox.db.models.Product.schema(t()).create({ pName: 'Tarde', pCode: 'Tarde', ProPrice: 6000, pState: 1, idStore: STORE, manageStock: true, stock: 10, taxCode: 'IVA_EXCLUIDO', priceIncludesTax: true })

 ids.Tarde = String(row.get('pId'))
    await sell([{ p: 'Tarde', qty: 2 }], 12000); expect(await lazy().purchases.Mutation.openInventoryValuation(null, { idempotencyKey: 'tp-open-43-key', lines: [{ unitType: 'PRODUCT', unitId: ids.Tarde, unitCost: '2500' }] }, context)).toMatchObject({ success: true })
    await expectToday({ sales: 12000, tax: 0, cost: null, profit: null }); newDay(); await sell([{ p: 'Tarde', qty: 1 }], 6000); await expectToday({ sales: 6000, tax: 0, cost: 2500, profit: 3500 })
  })

  it('44 cobrar una venta en espera da la misma ganancia que venderla directo', async () => {
    newDay(); const id = '00000000-0000-4000-8000-000000000044'

 await newProduct('Agua', 5000, 'IVA_EXCLUIDO'); await buy('Agua', 10, '2000', 'IVA_EXCLUIDO')
    await lazy().pending.save({ id, ticket: 'E-44', itemCount: 1, total: '10000', itemsSummary: 'Agua', snapshot: JSON.stringify({ values: {}, products: [{ pId: ids.Agua, pName: 'Agua', ProQuantity: 2, ProPrice: 5000, dataExtra: [] }] }) }, actor.id)
    await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 })
    await lazy().pending.claim(id, actor.id); await sell([{ p: 'Agua', qty: 2 }], 10000, { pendingSaleId: id }); await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 6000 })
  })

  it('45 la factura llega más cara y luego se devuelve la venta: coincide con el libro (el reintegro usa el costo de la venta, pendiente de contador)', async () => {
    newDay(); await newProduct('Ron', 50000, 'IVA_EXCLUIDO'); const receipt = await receive('Ron', 10, '20000'); const { ref } = await sell([{ p: 'Ron', qty: 4 }], 200000)

    await invoice(receipt, 10, '23000'); await refund(ref, 4, 'RESTOCK'); await expectToday({ sales: 0, tax: 0, cost: 12000, profit: -12000 })
    // Las 10 quedaron valoradas en 218.000: al venderlas, el total vuelve a ser exacto (10 × 23.000 = 230.000).
    await sell([{ p: 'Ron', qty: 10 }], 500000); await expectToday({ sales: 500000, tax: 0, cost: 230000, profit: 270000 })
  })

  it('46 apagar el control de inventario entre la venta y la devolución: sin reingreso, el costo no vuelve', async () => {
    newDay(); await newProduct('Taza', 10000, 'IVA_EXCLUIDO'); await buy('Taza', 10, '4000', 'IVA_EXCLUIDO'); const { ref } = await sell([{ p: 'Taza', qty: 2 }], 20000)
    const stock = require('../../stock/interfaces/graphql/resolvers/stock.resolver').stockResolvers

    expect(await stock.Mutation.updateManageStock(undefined, { input: { pId: ids.Taza, manageStock: false } }, context)).toMatchObject({ success: true })
    await refund(ref, 2, 'NO_STOCK'); await expectToday({ sales: 0, tax: 0, cost: 8000, profit: -8000 })
  })

  it('47 mensajero externo que cobra el comercio: suma; gratis o pagado directo al domiciliario: no pasa por caja', async () => {
    newDay(); const method = async (code: string, mode: string, fee: string | null) => await lazy().delivery.createMethod.execute({ code, name: code, mode, defaultFeeMinor: fee, allowFeeOverride: fee === null, active: true }, actor.id)
    const external = await method('EXTERNO', 'MERCHANT_EXTERNAL', null); const free = await method('GRATIS', 'MERCHANT_SUBSIDIZED', '0'); const direct = await method('DIRECTO', 'THIRD_PARTY_DIRECT', null)

    await sell([{ p: 'Pan', qty: 1 }], 12000, { valueDelivery: 7000, delivery: { methodId: external.id, customerFee: '7000.00', providerCost: '5000.00', providerName: 'Moto', expectedRevision: external.revision }, expectedCheckoutTotal: '12000.00' }); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 10000 }, 7000)
    await sell([{ p: 'Pan', qty: 1 }], 5000, { delivery: { methodId: free.id, customerFee: '0.00', expectedRevision: free.revision }, expectedCheckoutTotal: '5000.00' }); await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 13000 }, 7000)
    await sell([{ p: 'Pan', qty: 1 }], 5000, { delivery: { methodId: direct.id, customerFee: '6000.00', providerName: 'Moto', expectedRevision: direct.revision }, expectedCheckoutTotal: '5000.00' }); await expectToday({ sales: 15000, tax: 0, cost: 6000, profit: 16000 }, 7000)
  })

  it('48 devolver o cancelar una venta con domicilio: el domicilio se conserva y sigue contando', async () => {
    newDay(); const own = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='PROPIO'`))[0]
    const send = async () => await sell([{ p: 'Pan', qty: 2 }], 14000, { valueDelivery: 4000, delivery: { methodId: own.id, customerFee: '4000.00', expectedRevision: Number(own.revision) }, expectedCheckoutTotal: '14000.00' }, true)
    const first = await send()

 await refund(first.ref, 1, 'RESTOCK', { cash: true }); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 7000 }, 4000)
    const second = await send()

 await lazy().cancellations.request({ saleReference: second.ref, reason: 'Desiste', idempotencyKey: `can-${second.ref}`, disposition: 'RESTOCK', cashSessionId: sessionId, lineDispositions: [], retainedChargesMinor: '400000' })
    await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 11000 }, 8000)
  })

  it('49 cambiar la cuenta contable de domicilios: lo ya cobrado sigue contando', async () => {
    newDay(); const own = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='PROPIO'`))[0]
    const send = async () => await sell([{ p: 'Pan', qty: 1 }], 9000, { valueDelivery: 4000, delivery: { methodId: own.id, customerFee: '4000.00', expectedRevision: Number(own.revision) }, expectedCheckoutTotal: '9000.00' })

    await send(); await sandbox.db.connect().query(`INSERT INTO "${t()}.accounting_accounts" ("id","idStore","code","name","type","normalSide","active","createdAt","updatedAt") VALUES ('acc-dom-2',:s,'41359599','Domicilios 2','INCOME','CREDIT',1,:at,:at)`, { replacements: { s: STORE, at: new Date().toISOString() } })
    const { updateAccountingMapping } = require('../../accounting/application/accounting-mappings')
    const repo = new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)

    await repo.transaction(async (tx: unknown) => await updateAccountingMapping(tx, STORE, actor.id, { concept: 'DELIVERY_REVENUE', accountId: 'acc-dom-2', reason: 'Cambio de cuenta' }))
    await send(); const { pl } = await expectToday({ sales: 10000, tax: 0, cost: 4000, profit: 14000 }, 8000)

 expect(pl.operatingRevenue).toBe('18000.00')
  })

  it('50 el domicilio cae en la hora en que se cobró, y varias ventas de la misma hora se suman', async () => {
    newDay('08:10'); const own = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='PROPIO'`))[0]
    const send = async () => await sell([{ p: 'Pan', qty: 1 }], 9000, { valueDelivery: 4000, delivery: { methodId: own.id, customerFee: '4000.00', expectedRevision: Number(own.revision) }, expectedCheckoutTotal: '9000.00' })

    await send(); clock('16:05'); await send(); clock('16:55'); await send(); clock('17:01'); await send()
    const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day', granularity: 'hour' }, metrics: ['delivery_income', 'gross_profit'] }, context)
    const moved = (trend.points as Array<{ bucket: string, metrics: Array<{ value: number | null }> }>).filter(p => (p.metrics[0].value ?? 0) !== 0).map(p => [p.bucket.slice(11, 13), p.metrics[0].value, p.metrics[1].value])

    expect(moved).toEqual([['08', 4000, 7000], ['16', 8000, 14000], ['17', 4000, 7000]])
  })

  it('51 costo del mensajero: se informa en su hora, no baja la ganancia y el domicilio cancelado no cuenta', async () => {
    newDay('09:20'); const find = async (code: string) => (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"=:code`, { code }))[0]
    const external = await find('EXTERNO'); const free = await find('GRATIS'); const direct = await find('DIRECTO')
    const paid = async () => await sell([{ p: 'Pan', qty: 1 }], 12000, { valueDelivery: 7000, delivery: { methodId: external.id, customerFee: '7000.00', providerCost: '5000.00', providerName: 'Moto', expectedRevision: Number(external.revision) }, expectedCheckoutTotal: '12000.00' })
    const read = async () => await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day', granularity: 'hour' }, metrics: ['courier_cost', 'gross_profit'] }, context)
    const totals = async () => (await read()).metrics.map((m: { value: number }) => m.value)

    await paid(); expect(await totals()).toEqual([5000, 10000]); clock('15:10')
    await sell([{ p: 'Pan', qty: 1 }], 5000, { delivery: { methodId: free.id, customerFee: '0.00', providerCost: '3000.00', expectedRevision: Number(free.revision) }, expectedCheckoutTotal: '5000.00' }); expect(await totals()).toEqual([8000, 13000])
    await sell([{ p: 'Pan', qty: 1 }], 5000, { delivery: { methodId: direct.id, customerFee: '6000.00', providerName: 'Moto', expectedRevision: Number(direct.revision) }, expectedCheckoutTotal: '5000.00' }); expect(await totals()).toEqual([8000, 16000])
    const moved = ((await read()).points as Array<{ bucket: string, metrics: Array<{ value: number | null }> }>).filter(p => (p.metrics[0].value ?? 0) !== 0).map(p => [p.bucket.slice(11, 13), p.metrics[0].value])

 expect(moved).toEqual([['09', 5000], ['15', 3000]])
    const last = await paid()

 await sandbox.db.connect().query(`UPDATE "${t()}.sale_deliveries" SET "deliveryStatus"='CANCELLED' WHERE "saleReference"=:ref`, { replacements: { ref: last.ref } })
    expect(await totals()).toEqual([8000, 26000]); newDay(); expect(await totals()).toEqual([0, 0])
  })

  it('52 mensajero: estados reales, venta cancelada y costo sin indicar', async () => {
    const find = async (code: string) => (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"=:code`, { code }))[0]
    const external = await find('EXTERNO'); const free = await find('GRATIS'); const own = await find('PROPIO'); const { updateStatus } = lazy().delivery
    const send = async (method: Record<string, unknown>, fee: number, cost: string | null, cash = false) => await sell([{ p: 'Pan', qty: 1 }], 5000 + fee, { valueDelivery: fee, delivery: { methodId: method.id, customerFee: fee.toFixed(2), ...(cost ? { providerCost: cost } : {}), ...(method === external ? { providerName: 'Moto' } : {}), expectedRevision: Number(method.revision) }, expectedCheckoutTotal: (5000 + fee).toFixed(2) }, cash)
    const cancel = async (ref: string, kept: string) => await lazy().cancellations.request({ saleReference: ref, reason: 'Desiste', idempotencyKey: `can-${ref}`, disposition: 'RESTOCK', cashSessionId: sessionId, lineDispositions: [], ...(kept === '0' ? {} : { retainedChargesMinor: kept }) })
    const read = async () => (await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day' }, metrics: ['courier_cost', 'couriers_without_cost', 'gross_profit'] }, context)).metrics.map((m: { value: number }) => m.value)

    newDay(); const a = await send(external, 7000, '5000.00')

 await updateStatus.execute(a.ref, 'PENDING', 'DISPATCHED', actor.id); expect(await read()).toEqual([5000, 0, 10000])
    await updateStatus.execute(a.ref, 'DISPATCHED', 'DELIVERED', actor.id); expect(await read()).toEqual([5000, 0, 10000])
    const b = await send(external, 7000, '900.00')

 await updateStatus.execute(b.ref, 'PENDING', 'CANCELLED', actor.id); expect((await read())[0]).toBe(5000)
    // Gratis y cancelada sin salir: no hay a quién pagarle. Cobrada y cancelada: el domicilio se conserva, y su costo.
    newDay(); await cancel((await send(free, 0, '3000.00', true)).ref, '0'); expect(await read()).toEqual([0, 0, 0])
    await cancel((await send(external, 7000, '5000.00', true)).ref, '700000'); expect(await read()).toEqual([5000, 0, 7000])
    const left = await send(free, 0, '3000.00', true)

 await updateStatus.execute(left.ref, 'PENDING', 'DISPATCHED', actor.id); await cancel(left.ref, '0'); expect(await read()).toEqual([8000, 0, 7000])
    // Un externo sin costo indicado se avisa; a un empleado propio puede no pagársele por viaje.
    newDay(); await send(external, 7000, null); await send(own, 4000, null); expect(await read()).toEqual([0, 1, 17000])
  })

  it('53 costo del mensajero en el límite del día', async () => {
    const external = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='EXTERNO'`))[0]
    const send = async (cost: string) => await sell([{ p: 'Pan', qty: 1 }], 12000, { valueDelivery: 7000, delivery: { methodId: external.id, customerFee: '7000.00', providerCost: cost, providerName: 'Moto', expectedRevision: Number(external.revision) }, expectedCheckoutTotal: '12000.00' })
    const read = async (from: string) => (await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from, to: from }, metrics: ['courier_cost'] }, context)).metrics[0].value

    newDay('23:59'); const first = day

 jest.setSystemTime(new Date(`${day}T23:59:59.999-05:00`)); await send('5000.00')
    newDay('00:00'); await send('1000.00'); expect([await read(first), await read(day)]).toEqual([5000, 1000])
  })

  it('54 redondeo del efectivo, al vender y al devolver: va aparte, no mueve la ganancia', async () => {
    newDay(); const pay = (cashRounding: string, cash: number, key: string) => ({ discount: { type: 'AMOUNT', value: 30 }, change: 0, paymentInput: { methodId: cashId, amountApplied: '4970.00', cashTendered: cash.toFixed(2), expectedChange: '0.00', cashRounding, idempotencyKey: key, confirmed: true } })
    const down = await sell([{ p: 'Pan', qty: 1 }], 4970, pay('DOWN', 4950, 'red-1'), true)

 await expectToday({ sales: 4970, tax: 0, cost: 2000, profit: 2970 })
    await sell([{ p: 'Pan', qty: 1 }], 4970, pay('UP', 5000, 'red-2'), true); await expectToday({ sales: 9940, tax: 0, cost: 4000, profit: 5940 })
    await refund(down.ref, 1, 'RESTOCK', { cash: true }); await expectToday({ sales: 4970, tax: 0, cost: 2000, profit: 2970 })
  })

  it('55 vender y devolver lo producido usa su costo de producción', async () => {
    newDay(); await newProduct('Hecho', 5000, 'IVA_EXCLUIDO')
    expect((await lazy().inventory.Mutation.registerInventoryEntry(null, { input: { idempotencyKey: 'prod-hecho', unitId: ids.Hecho, origin: 'PRODUCTION', units: 5, note: 'Cocina', unitCost: '1500' } }, context)).success).toBe(true); await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 })
    const sale = await sell([{ p: 'Hecho', qty: 2 }], 10000)

 await expectToday({ sales: 10000, tax: 0, cost: 3000, profit: 7000 })
    await refund(sale.ref, 1, 'RESTOCK'); await expectToday({ sales: 5000, tax: 0, cost: 1500, profit: 3500 })
  })

  it('56 varias cajas a la vez: ninguna venta se pierde ni se repite', async () => {
    newDay(); await Promise.all([sell([{ p: 'Pan', qty: 1 }], 5000), sell([{ p: 'Pan', qty: 2 }], 10000), sell([{ p: 'Pan', qty: 3 }], 15000)]); await expectToday({ sales: 30000, tax: 0, cost: 12000, profit: 18000 })
  })

  it('57 un cargo antiguo sin clasificar que resulta ser domicilio del comercio suma el día en que se clasifica', async () => {
    newDay(); const { postEntry } = require('../../accounting/application/ledger'); const { reclassifyUnclassifiedCharges } = require('../../accounting/application/accounting-mappings')
    const repo = new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)

    await repo.transaction(async (tx: unknown) => await postEntry(tx, STORE, { sourceType: 'ADJUSTMENT', sourceId: 'cargo-antiguo', accountingDate: day, description: 'Cargo antiguo', createdBy: actor.id, lines: [{ concept: 'COLLECTION_CASH', debitMinor: 300000n, creditMinor: 0n }, { concept: 'UNCLASSIFIED_CHARGES', debitMinor: 0n, creditMinor: 300000n }] }))
    await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 }); newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000)
    await repo.transaction(async (tx: unknown) => await reclassifyUnclassifiedCharges(tx, STORE, actor.id, { target: 'DELIVERY_REVENUE', amountMinor: 300000n, reason: 'Era domicilio propio', idempotencyKey: 'reclas-1' })); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 6000 }, 3000)
  })

  it('28 bolsa plástica gravada y regalada: su impuesto lo asume el comercio, no baja lo vendido', async () => {
    newDay(); await sell([{ p: 'Pan', qty: 1 }, { p: 'Bolsa', qty: 2, free: true }], 5000)
    const { trend } = await expectToday({ sales: 5000, tax: 0, cost: null, profit: null })

 expect(trend.coverage.unknownCostUnits).toBe(2)
  })

  it('30 devolver un plato con receta: baja la venta y la comida preparada no recupera costo', async () => {
    newDay(); const { ref } = await sell([{ p: 'Bandeja', qty: 2 }], 40000)

 await refund(ref, 1, 'NO_STOCK'); await expectToday({ sales: 20000, tax: 0, cost: 6000, profit: 14000 })
  })

  it('31 devolver un producto con complemento: vuelven el precio y el costo de los dos', async () => {
    newDay(); const { ref } = await sell([{ p: 'Pan', qty: 2, extras: 2 }], 12000)

 await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 6000, tax: 0, cost: 2400, profit: 3600 })
  })

  it('32 IVA que se suma al precio: lo cobrado lo incluye, la ganancia no', async () => {
    newDay(); await newProduct('Lámpara', 10000, 'IVA_19'); await sandbox.db.models.Product.schema(t()).update({ priceIncludesTax: false }, { where: { pId: ids['Lámpara'] } }); await buy('Lámpara', 5, '4000', 'IVA_19')
    const { ref } = await sell([{ p: 'Lámpara', qty: 2 }], 23800)

 await expectToday({ sales: 23800, tax: 3800, cost: 8000, profit: 12000 })
    await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 11900, tax: 1900, cost: 4000, profit: 6000 })
  })

  it('33 domicilio propio gravado: su impuesto no toca los productos', async () => {
    newDay(); const own = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='PROPIO'`))[0]

    await sell([{ p: 'Camisa', qty: 1 }], 15900, { valueDelivery: 4000, delivery: { methodId: own.id, customerFee: '4000.00', expectedRevision: Number(own.revision) }, expectedCheckoutTotal: '15900.00' })
    // 4.000 con IVA 19 % incluido: 3.361,34 de ingreso por domicilio.
    await expectToday({ sales: 11900, tax: 1900, cost: 6000, profit: 7361.34 }, 3361.34)
  })

  it('34 devolver de a una hasta el final con centavos partidos: todo queda exactamente en cero', async () => {
    newDay(); await newProduct('Dulce', 3333, 'IVA_19'); await buy('Dulce', 3, '1000.33', 'IVA_19'); const { ref } = await sell([{ p: 'Dulce', qty: 3 }], 6699.33, { discount: { type: 'PERCENT', value: 33 } })

    for (let i = 0; i < 3; i++) await refund(ref, 1, 'RESTOCK')
    await expectToday({ sales: 0, tax: 0, cost: 0, profit: 0 })
  })

  it('35 devolver una venta con propina: la propina no se toca', async () => { newDay(); const { ref } = await sell([{ p: 'Pan', qty: 2 }], 11000, { tip: 1000 })

 await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 }) })

  it('36 entrar inventario (conteo o producción) no es ganancia ni costo de lo vendido', async () => {
    newDay(); await sell([{ p: 'Pan', qty: 1 }], 5000)
    for (const [origin, extra] of [['COUNT', {}], ['PRODUCTION', { unitCost: '1500' }]] as const) expect(await lazy().inventory.Mutation.registerInventoryEntry(null, { input: { idempotencyKey: `tp-entry-${origin}`, unitId: ids.Pan, origin, units: 3, note: 'Conteo', ...extra } }, context)).toMatchObject({ success: true })
    await expectToday({ sales: 5000, tax: 0, cost: 2000, profit: 3000 })
  })

  it('37 con el resumen guardado (ventas grandes) la cifra es la misma, y una devolución posterior lo actualiza', async () => {
    newDay(); await newProduct('Jugo', 5000, 'IVA_EXCLUIDO'); await buy('Jugo', 10, '2000', 'IVA_EXCLUIDO'); const { ref } = await sell([{ p: 'Jugo', qty: 4 }], 20000); const db = sandbox.db.connect()
    const { syncSaleCostRollup } = require('../../inventory_valuation/infrastructure/persistence/sale-cost-rollup'); const { syncSaleRollup } = require('../../sales/infrastructure/persistence/sale-rollup')
    const sync = async () => { for (let i = 0; i < 3; i++) { await syncSaleCostRollup(db, STORE); await syncSaleRollup(db, STORE) } }

    clock('15:00'); await sync(); await expectToday({ sales: 20000, tax: 0, cost: 8000, profit: 12000 })
    await refund(ref, 1, 'RESTOCK'); await expectToday({ sales: 15000, tax: 0, cost: 6000, profit: 9000 }); clock('17:00'); await sync(); await expectToday({ sales: 15000, tax: 0, cost: 6000, profit: 9000 })
  })

  it('38 el ajuste del proveedor cae en la hora en que se registró y se muestra aparte', async () => {
    newDay('08:00'); await newProduct('Miel', 20000, 'IVA_EXCLUIDO'); const receipt = await receive('Miel', 2, '5000')

 await sell([{ p: 'Miel', qty: 2 }], 40000); clock('16:30'); await invoice(receipt, 2, '6000')
    const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day', granularity: 'hour' }, metrics: ['purchase_cost_adjustments', 'gross_profit'] }, context)
    const moved = (trend.points as Array<{ bucket: string, metrics: Array<{ id: string, value: number | null }> }>).filter(p => (p.metrics[0].value ?? 0) !== 0).map(p => [p.bucket.slice(11, 13), p.metrics[0].value])

    expect(moved).toEqual([['16', 2000]]); expect(trend.metrics.map((m: { value: number }) => m.value)).toEqual([2000, 28000])
  })

  it('39 sin permiso de finanzas no se entrega la ganancia, pero sí las ventas', async () => {
    const seller = { ...context, access: { idStore: STORE, isOwner: false, permissions: { dashboard: ['read'], orders: ['read'] } } }

    await expect(lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day' }, metrics: ['gross_profit'] }, seller)).rejects.toBeDefined()
    expect((await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'day' }, metrics: ['net_sales'] }, seller)).metrics).toHaveLength(1)
  })

  it('40 el mes completo suma lo mismo que el estado de resultados del mes', async () => {
    const from = '2026-04-01'; const to = day; const metrics = ['revenue_ex_tax', 'delivery_income', 'net_cogs_known']
    const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from, to }, metrics }, context); const pl = await lazy().reports.Query.profitAndLoss(null, { from, to }, context)
    const value = Object.fromEntries((trend.metrics as Array<{ id: string, value: number }>).map(m => [m.id, m.value]))

    expect(value.delivery_income).toBeGreaterThan(0); expect(round(value.revenue_ex_tax + value.delivery_income)).toBe(Number(pl.netRevenue))
    expect(value.net_cogs_known).toBe(Number(pl.costOfSales))
  })
})
