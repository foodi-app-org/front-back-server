/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Indicadores financieros sobre un tenant real en SQLite, con los flujos reales
 * de venta, devolución, cancelación y reembolso externo. Ningún registro
 * histórico se edita para "cuadrar": solo se mueven fechas de datos de prueba
 * para simular otro día.
 */
const STORE = 'store-indicators-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: (actor = cashier) => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  sales: require('../interfaces/graphql/resolvers/sales.resolver').salesResolvers,
  services: require('../infrastructure/services').SalesServicesFactory,
  eventBus: require('@shared/infrastructure/event-bus').eventBus
})
const context = () => ({
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
})
const PRICE = 10000
const day = () => {
  const { normalizeDashboardFilter } = require('../../dashboard_commercial/application/filters.validator')

  return normalizeDashboardFilter({ preset: 'day' })
}

describe('Indicadores de ventas — integración SQLite', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(sandbox.db.tenant)
  let sessionId: string
  let cashId: string
  let cardId: string
  let productId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashId = methods.find((m: { financialKind: string }) => m.financialKind === 'CASH').payId
    cardId = methods.find((m: { financialKind: string }) => m.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY',
      reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashId, cardId]
    })).id
    productId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Arepa', pCode: 'AR-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 100
    })).get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const sell = async (ref: string, quantity: number, methodId = cashId) => {
    const total = (PRICE * quantity).toFixed(2)
    const cash = methodId === cashId
    const result = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: methodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId, amountApplied: total, ...(cash ? { cashTendered: total, expectedChange: '0.00' } : { authorizationReference: `AUT-${ref}` }), idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context())

    expect(result).toMatchObject({ success: true })
  }
  const indicators = async (range = day(), asOf: 'NOW' | 'PERIOD_CLOSE' = 'NOW') =>
    lazy().sales.Query.getSalesIndicators(null, { filter: range === day() ? { preset: 'day' } : range, asOf }, context())
  const settlement = async (ref: string) =>
    lazy().sales.Type.StoreOrders.settlement({ pCodeRef: ref, idStore: STORE }, null, context())
  const line = async (ref: string) => (await lazy().refunds().preview(ref)).lines[0]

  it('caso real: dos ventas y una cancelada el mismo día', async () => {
    await sell('A-1', 2)
    await sell('A-2', 1)
    await lazy().cancellations.request({ saleReference: 'A-2', reason: 'Error', idempotencyKey: 'cancel-A-2', disposition: 'RESTOCK', cashSessionId: sessionId })

    const today = await indicators()

    expect(today).toMatchObject({
      grossSalesAmountMinor: '3000000', grossSalesCount: 2, refundAmountMinor: '1000000', refundCount: 1,
      netSalesAmountMinor: '2000000', effectiveSalesCount: 1, fullyRefundedSalesCount: 1, averageTicketMinor: '2000000'
    })
    expect(await lazy().sales.Query.getTodaySales(null, {}, context())).toBe(1)
    expect((await lazy().sales.Query.getSalesAmountToday(null, {}, context())).total).toBe(20000)
    expect(await settlement('A-2')).toMatchObject({ state: 'FULLY_REFUNDED', originalMinor: '1000000', netMinor: '0' })
    expect(await settlement('A-1')).toMatchObject({ state: 'PAID', netMinor: '2000000' })
    // The operational status is untouched: still CONCLUIDA.
    const order = await sandbox.db.connect().query(`SELECT t."name" FROM ${(await v()).orders} o
      JOIN "${sandbox.db.tenant}.order_status_types" t ON t."idStatus" = o."idStatus" WHERE o."pCodeRef" = 'A-2'`, { type: 'SELECT', plain: true })

    expect(order).toEqual({ name: 'CONCLUIDA' })
  })

  it('atribuye ventas concluidas por el cobro y separa productos, pagos y motivos de devolución', async () => {
    const { employeeSalesAnalytics } = require('../infrastructure/queries/employee-sales-analytics')
    const input = { storeId: STORE, actorId: cashier.id, days: 7, timezone: day().timezone, includeRefunds: true }
    const result = await employeeSalesAnalytics(input)

    expect(result).toMatchObject({
      available: true, count: 2, merchandiseMinor: '3000000', averageMinor: '1500000',
      products: [{ label: 'Arepa', count: 3 }],
      paymentMethods: [expect.objectContaining({ count: 2, amountMinor: '3000000' })],
      refunds: { count: 1, sales: 1, amountMinor: '1000000', reasons: [{ label: 'Cancelación total: Error', count: 1, amountMinor: '1000000' }] }
    })
    expect(result.byDay).toHaveLength(7)
    expect(result.byDay.at(-1)).toMatchObject({ count: 2, amountMinor: '3000000' })
    expect(result.byHour.reduce((total: number, item: { count: number }) => total + item.count, 0)).toBe(2)
    await expect(employeeSalesAnalytics({ ...input, actorId: supervisor.id })).resolves.toMatchObject({ count: 0 })
    await expect(employeeSalesAnalytics({ ...input, actorId: null })).resolves.toMatchObject({ available: false, count: 0 })
    await expect(employeeSalesAnalytics({ ...input, includeRefunds: false })).resolves.toMatchObject({ refunds: null })
  })

  it('traza cobros, productos, arqueos y reembolsos del empleado dentro de un turno', async () => {
    const { employeeCashSessions, employeeCashSessionActivity } = require('../infrastructure/queries/employee-cash-sessions')
    const scope = { storeId: STORE, employeeId: cashier.id }

    expect(await employeeCashSessions(scope, 1)).toMatchObject({
      sessions: [{ id: sessionId, registerName: 'Caja', openedByEmployee: true, closedByEmployee: false }],
      hasMore: false
    })
    const detail = await employeeCashSessionActivity({
      ...scope, sessionId, viewerId: supervisor.id, page: 1, includeRefundReasons: true
    })

    expect(detail).toMatchObject({
      traceAvailable: true,
      summary: { count: 2, merchandiseMinor: '3000000', collectedMinor: '3000000', refundedMinor: '1000000' },
      products: [{ label: 'Arepa', count: 3 }],
      events: expect.arrayContaining([
        expect.objectContaining({ kind: 'OPEN' }),
        expect.objectContaining({ kind: 'COUNT_OPENING' }),
        expect.objectContaining({ kind: 'COLLECTION', direction: 'IN', reference: 'A-1', amountMinor: '2000000' }),
        expect.objectContaining({ kind: 'REFUND', direction: 'OUT', reference: 'A-2', amountMinor: '1000000' }),
        expect.objectContaining({ kind: 'REFUND_CASH', direction: 'OUT' })
      ])
    })
    const nonParticipant = { ...scope, employeeId: supervisor.id }

    expect(await employeeCashSessions(nonParticipant, 1)).toEqual({ sessions: [], hasMore: false })
    await expect(employeeCashSessionActivity({
      ...nonParticipant, sessionId, viewerId: supervisor.id, page: 1, includeRefundReasons: true
    })).resolves.toBeNull()
  })

  it('respeta el arqueo ciego para el titular del turno al mostrar la trazabilidad personal', async () => {
    const { employeeCashSessionActivity } = require('../infrastructure/queries/employee-cash-sessions')
    const register = await lazy().cash.operations.saveRegister({
      code: 'CAJA-CIEGA', name: 'Caja ciega', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: true, active: true
    })
    const session = await lazy().cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY',
      reference: 'Fondo', idempotencyKey: 'open-blind', selectedPaymentMethodIds: [cashId]
    })
    const input = {
      storeId: STORE, employeeId: cashier.id, sessionId: session.id,
      viewerId: cashier.id, page: 1, includeRefundReasons: false
    }

    await expect(employeeCashSessionActivity(input)).resolves.toMatchObject({
      traceAvailable: false, summary: null, products: [], events: []
    })
    await expect(employeeCashSessionActivity({ ...input, viewerId: supervisor.id })).resolves.toMatchObject({
      traceAvailable: true, events: expect.arrayContaining([expect.objectContaining({ kind: 'OPEN' })])
    })
  })

  it('itemsCount: unidades vendidas de cada orden, del mismo lote que settlement', async () => {
    const context_ = context()
    const count = (ref: string) => lazy().sales.Type.StoreOrders.itemsCount({ pCodeRef: ref, idStore: STORE }, null, context_)

    await expect(Promise.all([count('A-1'), count('A-2')])).resolves.toEqual([2, 1])
    await expect(lazy().sales.Type.StoreOrders.itemsCount({ pCodeRef: 'A-1', idStore: 'otra-tienda' }, null, context_)).resolves.toBeNull()
  })

  it('el dashboard comercial usa los mismos números', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const summary = await new SequelizeDashboardCommercialRepository(sandbox.db.tenant).getSummary({ ...day() })

    expect(summary).toMatchObject({
      grossRevenue: expect.objectContaining({ value: 30000 }), refunds: expect.objectContaining({ value: 10000 }),
      revenue: expect.objectContaining({ value: 20000 }), orders: expect.objectContaining({ value: 1 }),
      grossOrders: expect.objectContaining({ value: 2 }), fullyRefundedOrders: expect.objectContaining({ value: 1 }),
      averageTicket: expect.objectContaining({ value: 20000 })
    })
  })

  it('devoluciones parciales acumuladas hasta el total', async () => {
    await sell('P-1', 3)
    const refund = async (key: string) => lazy().refunds().request({ saleReference: 'P-1', scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: (await line('P-1')).shoppingCartId, quantity: 1, disposition: key.endsWith('3') ? 'DAMAGED' : 'RESTOCK' }],
      reason: 'Parcial', idempotencyKey: key })

    await refund('p1-1')
    expect(await settlement('P-1')).toMatchObject({ state: 'PARTIALLY_REFUNDED', netMinor: '2000000' })
    await refund('p1-2')
    expect((await indicators()).partiallyRefundedSalesCount).toBe(1)
    // Last unit without restock: money decides, the sale is fully refunded.
    await refund('p1-3')
    expect(await settlement('P-1')).toMatchObject({ state: 'FULLY_REFUNDED', netMinor: '0', returnedUnits: 3 })
    expect(await indicators()).toMatchObject({ effectiveSalesCount: 1, fullyRefundedSalesCount: 2, partiallyRefundedSalesCount: 0 })
  })

  it('reembolso externo: pendiente no cambia el estado; confirmado sí; rechazado no', async () => {
    await sell('E-1', 1, cardId)
    await sell('E-2', 1, cardId)
    const pending = await lazy().refunds().request({ saleReference: 'E-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Tarjeta', idempotencyKey: 'e1' })

    expect(pending.status).toBe('PENDING_EXTERNAL')
    expect(await settlement('E-1')).toMatchObject({ state: 'PAID', refundPending: true, pendingRefundMinor: '1000000' })

    await lazy().refunds(supervisor).confirmExternal({ refundId: pending.id, externalReference: 'BANK-1', externallyVerified: true, idempotencyKey: 'e1-ok' })
    expect(await settlement('E-1')).toMatchObject({ state: 'FULLY_REFUNDED', refundPending: false })

    const rejected = await lazy().refunds().request({ saleReference: 'E-2', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Tarjeta', idempotencyKey: 'e2' })

    await lazy().refunds().cancel({ refundId: rejected.id, reason: 'El banco rechazó', idempotencyKey: 'e2-no' })
    expect(await settlement('E-2')).toMatchObject({ state: 'PAID', refundPending: false, netMinor: '1000000' })
  })

  it('una devolución de una venta de ayer resta dinero hoy pero no ventas de hoy; ayer conserva su cierre', async () => {
    await sell('Y-1', 1)
    const range = day()
    const yesterday = new Date(Date.parse(range.startAt) - 6 * 3_600_000)
    // Test fixture only: move the sale to yesterday. The refund happens now, as in production.
    // ADR-P10: the sale instant lives in its partition header and in sale_index (copy for listings).
    const header = await (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')).salePartitionOf(sandbox.db.tenant, 'Y-1')

    for (const table of [header, `${sandbox.db.tenant}.sale_index`]) {
      await sandbox.db.connect().query(`UPDATE "${table}" SET "createdAtMs" = :at WHERE "pCodeRef" = 'Y-1'`, { replacements: { at: yesterday.getTime() } })
    }
    const before = await indicators()

    await lazy().refunds().request({ saleReference: 'Y-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sessionId, reason: 'Ayer', idempotencyKey: 'y1' })
    const after = await indicators()

    expect(after.grossSalesCount).toBe(before.grossSalesCount)
    expect(after.effectiveSalesCount).toBe(before.effectiveSalesCount)
    expect(BigInt(after.refundAmountMinor) - BigInt(before.refundAmountMinor)).toBe(1000000n)
    expect(BigInt(after.netSalesAmountMinor) - BigInt(before.netSalesAmountMinor)).toBe(-1000000n)
    // Ticket stays a cohort figure: unaffected by a refund of another day.
    expect(after.averageTicketMinor).toBe(before.averageTicketMinor)

    const yRange = { preset: 'custom', from: yesterday.toISOString().slice(0, 10), to: yesterday.toISOString().slice(0, 10) }
    const atClose = await lazy().sales.Query.getSalesIndicators(null, { filter: yRange, asOf: 'PERIOD_CLOSE' }, context())
    const now = await lazy().sales.Query.getSalesIndicators(null, { filter: yRange, asOf: 'NOW' }, context())

    expect(atClose).toMatchObject({ effectiveSalesCount: 1, fullyRefundedSalesCount: 0, refundAmountMinor: '0' })
    expect(now).toMatchObject({ effectiveSalesCount: 0, fullyRefundedSalesCount: 1, refundAmountMinor: '0' })
  })

  it('la caja: un reembolso con tarjeta mueve dinero pero no el efectivo físico', async () => {
    const balance = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)

    await sell('K-1', 1, cardId)
    const before = { drawer: await balance(), kpi: await indicators() }
    const refund = await lazy().refunds().request({ saleReference: 'K-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Tarjeta', idempotencyKey: 'k1' })

    await lazy().refunds(supervisor).confirmExternal({ refundId: refund.id, externalReference: 'BANK-K1', externallyVerified: true, idempotencyKey: 'k1-ok' })
    const after = { drawer: await balance(), kpi: await indicators() }

    expect(after.drawer).toBe(before.drawer)
    expect(BigInt(after.kpi.refundAmountMinor) - BigInt(before.kpi.refundAmountMinor)).toBe(1000000n)
    expect(BigInt(after.kpi.totalRefundedMinor) - BigInt(before.kpi.totalRefundedMinor)).toBe(1000000n)

    // A cash refund does leave the drawer, by exactly its amount.
    await sell('K-2', 1)
    const cashBefore = await balance()

    await lazy().refunds().request({ saleReference: 'K-2', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sessionId, reason: 'Efectivo', idempotencyKey: 'k2' })
    expect(cashBefore - await balance()).toBe(1000000n)
  })

  it('notificaciones: una por estado de registro, sin duplicados, con método y responsable', async () => {
    const items = await lazy().sales.Query.getFinancialActivity(null, { limit: 50 }, context())
    const ids = items.map((i: { id: string }) => i.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'REFUND_COMPLETED', scope: 'TOTAL', cancellation: true, saleReference: 'A-2',
        amountMinor: '1000000', methodKind: 'CASH', actorId: cashier.id, actorName: cashier.id }),
      expect.objectContaining({ kind: 'REFUND_COMPLETED', scope: 'PARTIAL', saleReference: 'P-1' }),
      expect.objectContaining({ kind: 'REFUND_REJECTED', saleReference: 'E-2', reason: 'El banco rechazó' })
    ]))
    const again = await lazy().sales.Query.getFinancialActivity(null, { limit: 50 }, context())

    expect(again.map((i: { id: string }) => i.id)).toEqual(ids)
    // Per-sale financial history (order detail) uses the same read model.
    const history = await lazy().sales.Query.getFinancialActivity(null, { limit: 50, saleReference: 'P-1' }, context())

    expect(history.length).toBe(3)
    expect(history.every((i: { saleReference: string }) => i.saleReference === 'P-1')).toBe(true)
  })

  it('tiempo real: la señal SALES se emite solo después del commit', async () => {
    const seen: string[][] = []
    const off = lazy().eventBus.subscribe({ eventName: 'cash.management.changed', handler: async (e: { payload: { topics: string[] } }) => { seen.push(e.payload.topics) } })

    await sell('RT-1', 1)
    await lazy().refunds().request({ saleReference: 'RT-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sessionId, reason: 'RT', idempotencyKey: 'rt' })
    await new Promise(resolve => setTimeout(resolve, 50))
    off()
    expect(seen.some(topics => topics.includes('SALES'))).toBe(true)
    // A rejected operation emits nothing.
    seen.length = 0
    const off2 = lazy().eventBus.subscribe({ eventName: 'cash.management.changed', handler: async (e: { payload: { topics: string[] } }) => { seen.push(e.payload.topics) } })

    await expect(lazy().refunds().request({ saleReference: 'RT-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sessionId, reason: 'RT', idempotencyKey: 'rt-again' })).rejects.toThrow()
    await new Promise(resolve => setTimeout(resolve, 50))
    off2()
    expect(seen.filter(topics => topics.includes('SALES'))).toHaveLength(0)
  })

  it('concurrencia: dos cancelaciones simultáneas de la misma venta devuelven una sola vez', async () => {
    await sell('CC-1', 1)
    const before = await indicators()
    const results = await Promise.allSettled([
      lazy().cancellations.request({ saleReference: 'CC-1', reason: 'Doble', idempotencyKey: 'cc-a', disposition: 'RESTOCK', cashSessionId: sessionId }),
      lazy().cancellations.request({ saleReference: 'CC-1', reason: 'Doble', idempotencyKey: 'cc-b', disposition: 'RESTOCK', cashSessionId: sessionId })
    ])

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const after = await indicators()

    expect(BigInt(after.refundAmountMinor) - BigInt(before.refundAmountMinor)).toBe(1000000n)
    expect(after.refundCount - before.refundCount).toBe(1)
  })

  it('la tendencia suma lo mismo que el KPI (misma fuente de importe)', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const trend = await new SequelizeDashboardCommercialRepository(sandbox.db.tenant).getSalesTrend({ ...day() })
    const pointsCents = trend.points.reduce((sum: number, p: { revenue: number }) => sum + Math.round(p.revenue * 100), 0)

    expect(pointsCents).toBe(Math.round(trend.totalRevenue * 100))
  })

  it('cada serie de la tendencia suma su total y cuadra con el motor de indicadores', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const repository = new SequelizeDashboardCommercialRepository(sandbox.db.tenant)
    const trend = await repository.getSalesTrend({ ...day() })
    const engine = await indicators()

    type Point = Record<string, number | string>
    const cents = (field: string): number =>
      trend.points.reduce((sum: number, p: Point) => sum + Math.round(Number(p[field]) * 100), 0)
    const count = (field: string): number =>
      trend.points.reduce((sum: number, p: Point) => sum + Number(p[field]), 0)

    // Additive money series: Σ intervals = period total = engine (exact cents).
    expect(BigInt(cents('grossRevenue'))).toBe(BigInt(engine.grossSalesAmountMinor))
    expect(BigInt(cents('refunds'))).toBe(BigInt(engine.refundAmountMinor))
    expect(BigInt(cents('revenue'))).toBe(BigInt(engine.netSalesAmountMinor))
    expect(cents('discounts')).toBe(Math.round(trend.totalDiscounts * 100))
    expect(cents('tips')).toBe(Math.round(trend.totalTips * 100))
    expect(cents('delivery')).toBe(Math.round(trend.totalDelivery * 100))
    // Taxes: one source, counted once (same figure as the ACC-1 KPI).
    expect(BigInt(cents('taxes'))).toBe(await repository.taxCollectedMinor(day().startAt, day().endAt))
    expect(cents('taxes')).toBe(Math.round(trend.totalTaxes * 100))
    // Counts.
    expect(count('orders')).toBe(engine.grossSalesCount)
    expect(count('orders')).toBe(trend.totalGrossOrders)
    expect(count('refundCount')).toBe(engine.refundCount)
    expect(count('unitsSold')).toBe(trend.totalUnitsSold)
    expect(trend.totalOrders).toBe(engine.effectiveSalesCount)
    // The ticket is total ÷ count of the cohort, never an average of interval averages.
    expect(Math.round(trend.averageTicket * 100)).toBe(Number(engine.averageTicketMinor))
    // Net = gross − refunds on every interval; a pending refund never reduces it.
    for (const p of trend.points as Point[]) {
      expect(Math.round(Number(p.revenue) * 100)).toBe(Math.round(Number(p.grossRevenue) * 100) - Math.round(Number(p.refunds) * 100))
    }
    expect(Math.round(trend.pendingRefunds * 100)).toBe(Number(engine.pendingRefundAmountMinor))
    // Comparison series: same granularity, aligned by index, read as it closed.
    expect(trend.previousPoints).toHaveLength(trend.points.length)
    expect(trend.previousRange.endAt).toBe(trend.range.startAt)
    expect(trend.previousPoints.every((p: Point) => p.status === 'closed')).toBe(true)
    // Today is an open period: no interval after "now" is reported as closed.
    expect(trend.isPartial).toBe(true)
    expect(trend.points.filter((p: Point) => p.status === 'open')).toHaveLength(1)
    const firstFuture = trend.points.findIndex((p: Point) => p.status === 'future')

    if (firstFuture >= 0) {
      expect(trend.points.slice(firstFuture).every((p: Point) => p.status === 'future' && Number(p.orders) === 0)).toBe(true)
    }
  })

  it('una devolución de una venta que dejó de estar concluida no resta del neto', async () => {
    await sell('NC-1', 1)
    await lazy().refunds().request({ saleReference: 'NC-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sessionId, reason: 'NC', idempotencyKey: 'nc1' })
    const before = await indicators()

    // Fixture: a legacy status change moves the order out of CONCLUIDA.
    await sandbox.db.connect().query(`UPDATE "${sandbox.db.tenant}.sale_index" SET "idStatus" =
      (SELECT "idStatus" FROM "${sandbox.db.tenant}.order_status_types" WHERE "state" = 5) WHERE "pCodeRef" = 'NC-1'`)
    const after = await indicators()

    // The sale leaves the gross and its refund leaves the refunds: the net does not move.
    expect(BigInt(after.grossSalesAmountMinor) - BigInt(before.grossSalesAmountMinor)).toBe(-1000000n)
    expect(BigInt(after.refundAmountMinor) - BigInt(before.refundAmountMinor)).toBe(-1000000n)
    expect(after.netSalesAmountMinor).toBe(before.netSalesAmountMinor)
  })

  it('el dashboard compara contra el periodo anterior tal como cerró', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    // Yesterday holds Y-1 (moved earlier), refunded today: yesterday closed with 1 effective sale.
    const summary = await new SequelizeDashboardCommercialRepository(sandbox.db.tenant).getSummary({ ...day() })

    expect(summary.orders.previousValue).toBe(1)
  })

  it('categorías y top de productos restan las líneas devueltas y cuadran con las ventas netas', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const repo = new SequelizeDashboardCommercialRepository(sandbox.db.tenant)
    const k = await indicators()
    const net = Number(BigInt(k.netSalesAmountMinor)) / 100
    const byCategory = await repo.getSalesByCategory({ ...day() })

    expect(byCategory.totalRevenue).toBe(net)
    const top = await repo.getTopProducts({ ...day() })
    const arepa = top.find((p: { productName: string }) => p.productName === 'Arepa')

    expect(arepa.revenue).toBe(net)
    // Units: sold today minus units refunded today (all on the same product).
    const sold = await sandbox.db.connect().query(`SELECT COALESCE(SUM(sc."cantProducts"),0) AS "u" FROM ${(await v()).carts} sc
      JOIN ${(await v()).orders} o ON o."shoppingCartRefCode" = sc."shoppingCartRefCode"
      JOIN "${sandbox.db.tenant}.order_status_types" t ON t."idStatus" = o."idStatus"
      WHERE t."state" = 4 AND o."createdAt" >= :s`, { replacements: { s: day().startAt.replace('T', ' ').replace('Z', ' +00:00') }, type: 'SELECT', plain: true }) as { u: number }
    const returned = await sandbox.db.connect().query(`SELECT COALESCE(SUM(i."quantity"),0) AS "u" FROM "${sandbox.db.tenant}.sale_refund_items" i
      JOIN "${sandbox.db.tenant}.sale_refunds" r ON r."id" = i."refundId"
      JOIN ${(await v()).orders} o ON o."stPId" = r."saleId"
      JOIN "${sandbox.db.tenant}.order_status_types" t ON t."idStatus" = o."idStatus"
      WHERE r."status" = 'COMPLETED' AND t."state" = 4 AND r."confirmedAt" >= :s`, { replacements: { s: day().startAt }, type: 'SELECT', plain: true }) as { u: number }

    expect(arepa.unitsSold).toBe(Number(sold.u) - Number(returned.u))
  })

  it('tablero: columnas del backend, venta devuelta en DEVUELTAS y arrastre a RECHAZADA pide el flujo', async () => {
    const { orderResolvers } = require('../../status_order/interfaces/graphql/resolvers/order.resolver')
    const columns = await orderResolvers.Query.getOrderBoardColumns(null, {}, context())
    const titles = columns.map((c: { title: string }) => c.title)

    expect(titles.indexOf('DEVUELTAS')).toBe(titles.indexOf('CONCLUIDA') + 1)
    const rejected = columns.find((c: { state: number | null }) => c.state === 5)
    const concluded = columns.find((c: { state: number | null }) => c.state === 4)
    const column = (ref: string, idStatus: string) => lazy().sales.Type.StoreOrders.boardColumnId({ pCodeRef: ref, idStore: STORE, idStatus, boardStatusId: null }, null, context())

    expect(await column('A-2', concluded.id)).toBe('REFUNDED')
    expect(await column('A-1', concluded.id)).toBe(concluded.id)

    const move = (ref: string, toStatusId: string) => orderResolvers.Mutation.moveOrderBoardStatus(null,
      { input: { pCodeRef: ref, expectedStatusId: concluded.id, toStatusId } }, context())

    expect(await move('A-1', rejected.id)).toMatchObject({ success: false, code: 'REQUIRES_PAID_CANCELLATION' })
    expect(await move('A-2', rejected.id)).toMatchObject({ success: false, code: 'SALE_REFUNDED' })
    // Nothing changed: the sale is still CONCLUIDA and the refunded one still in DEVUELTAS.
    expect(await column('A-1', concluded.id)).toBe(concluded.id)
  })

  it('sin la tabla de correcciones (migración pendiente) siguen tablero, liquidación, mover y actividad; otro fallo no se oculta', async () => {
    const orderResolvers = lazy().orders
    const run = async (sql: string) => await sandbox.db.connect().query(sql)
    const [concluded, rejected] = [4, 5].map(state => (columns: Array<{ id: string; state: number | null }>) => columns.find(c => c.state === state)!.id)
    const columns = await orderResolvers.Query.getOrderBoardColumns(null, {}, context())
    const facts = lazy().services(STORE).facts
    const activity = async (limit: number) => (await lazy().sales.Query.getFinancialActivity(null, { limit }, context())).map((i: { id: string }) => i.id)
    const before = await activity(50)
    const corrections = `"${sandbox.db.tenant}.sale_corrections"`
    const away = `"${sandbox.db.tenant}.sale_corrections_away"`
    const order = { pCodeRef: 'A-2', idStore: STORE, idStatus: concluded(columns), boardStatusId: null }

    await run(`ALTER TABLE ${corrections} RENAME TO ${away}`)
    try {
      expect(await lazy().sales.Type.StoreOrders.boardColumnId(order, null, context())).toBe('REFUNDED')
      expect(await lazy().sales.Type.StoreOrders.settlement(order, null, context())).toMatchObject({ state: 'FULLY_REFUNDED' })
      const board = await orderResolvers.Query.getSalesStoreBoard(null, { fromDate: day().startAt, toDate: day().startAt, pages: [] }, context())

      expect(board.counts.find((c: { columnId: string }) => c.columnId === 'REFUNDED').count).toBeGreaterThan(0)
      expect(await orderResolvers.Mutation.moveOrderBoardStatus(null, { input: { pCodeRef: 'A-2', expectedStatusId: concluded(columns), toStatusId: rejected(columns) } }, context())).toMatchObject({ success: false, code: 'SALE_REFUNDED' })
      expect(await activity(50)).toEqual(before)
      expect(await activity(1)).toEqual(before.slice(0, 1))
    } finally {
      await run(`ALTER TABLE ${away} RENAME TO ${corrections}`)
    }

    // Any other failure (here, a missing column) is real: it must not read as "nothing was corrected".
    await run(`ALTER TABLE ${corrections} RENAME COLUMN "refundId" TO "refundIdAway"`)
    try {
      await expect(facts.byReferences(['A-2'])).rejects.toThrow(/no such column/)
      await expect(facts.recentRefunds(50)).rejects.toThrow(/no such column/)
    } finally {
      await run(`ALTER TABLE ${corrections} RENAME COLUMN "refundIdAway" TO "refundId"`)
    }
    expect(await activity(50)).toEqual(before)
  })

  it('aislamiento: otra tienda no ve ventas ni actividad de esta', async () => {
    const { SequelizeSalesFactsRepository } = require('../infrastructure/repositories/sequelize-sales-facts.repository')
    const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    // Same tenant tables, different store id: every query filters by idStore.
    const other = new SequelizeSalesFactsRepository('other-store', new SequelizeCashRepository(STORE))
    const range = day()

    expect(await other.cohort(range)).toEqual([])
    expect(await other.recentRefunds(50)).toEqual([])
    expect(await other.byReferences(['A-2'])).toEqual([])
  })
})
