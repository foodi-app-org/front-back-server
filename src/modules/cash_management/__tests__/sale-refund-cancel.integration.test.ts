/** @jest-environment node */
import { createTenantSandbox } from './support/tenant-sandbox'

/**
 * Flujo de dinero completo sobre un tenant real en SQLite temporal:
 * venta en efectivo (vía el resolver GraphQL, donde hoy vive la orquestación),
 * reintento idempotente, devolución parcial con reintegro de stock y
 * cancelación total. Verifica stock, saldo de caja y que nada se duplique.
 */
const STORE = 'store-sale-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const lazy = () => ({
  cash: require('../main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const PRICE = 10000
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Venta, devolución y cancelación — integración SQLite', () => {
  let sessionId: string
  let cashMethodId: string
  let productId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    const opened = await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })

    sessionId = opened.id

    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Hamburguesa', pCode: 'HAMB-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 10
    })

    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const stock = async () => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(productId)).get('stock'))
  const balance = async () => (await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor
  const sell = (ref: string, quantity: number) => {
    const total = (PRICE * quantity).toFixed(2)

    return lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)
  }
  let firstSaleId: string

  it('una venta en efectivo descuenta stock y suma a la caja', async () => {
    const result = await sell('SALE-1', 2)

    expect(result).toMatchObject({ success: true })
    firstSaleId = result.data.stPId
    expect(await stock()).toBe(8)
    expect(await balance()).toBe('12000000')
  })

  it('expone operador, caja y sesión reales en la evidencia de la venta', async () => {
    const { orders } = lazy()
    const payments = await orders.Type.StoreOrders.cashPaymentEvidence({ idStore: STORE, pCodeRef: 'SALE-1' }, {}, context)

    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ actorId: cashier.id, actorName: cashier.id, sessionId, registerName: 'Caja principal', direction: 'COLLECTION' })
    expect(payments[0]).toMatchObject({ registerId: expect.any(String), sessionOpenedAt: expect.any(String) })
    const foreign = await orders.Type.StoreOrders.cashPaymentEvidence({ idStore: 'other-store', pCodeRef: 'SALE-1' }, {}, context)

    expect(foreign).toBeNull()
  })

  it('reintentar la misma venta no descuenta ni cobra dos veces', async () => {
    const result = await sell('SALE-1', 2)

    expect(result).toMatchObject({ success: true })
    expect(result.data.stPId).toBe(firstSaleId)
    expect(await stock()).toBe(8)
    expect(await balance()).toBe('12000000')
  })

  it('una devolución parcial en efectivo reintegra stock y saca el dinero de la caja', async () => {
    const { refunds } = lazy()
    const preview = await refunds.preview('SALE-1')
    const line = preview.lines[0]

    expect(line).toMatchObject({ soldQuantity: 2, remainingQuantity: 2 })

    const refund = await refunds.request({
      saleReference: 'SALE-1', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }],
      cashSessionId: sessionId, reason: 'Cliente devolvió una unidad', idempotencyKey: 'refund-1'
    })

    expect(refund.status).toBe('COMPLETED')
    expect(await stock()).toBe(9)
    expect(await balance()).toBe('11000000')

    // Same key again: same refund, nothing moves.
    const replay = await refunds.request({
      saleReference: 'SALE-1', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }],
      cashSessionId: sessionId, reason: 'Cliente devolvió una unidad', idempotencyKey: 'refund-1'
    })

    expect(replay.id).toBe(refund.id)
    expect(await stock()).toBe(9)
    expect(await balance()).toBe('11000000')
  })

  it('no permite devolver más unidades de las que quedan', async () => {
    const { refunds } = lazy()
    const line = (await refunds.preview('SALE-1')).lines[0]

    expect(line.remainingQuantity).toBe(1)
    await expect(refunds.request({
      saleReference: 'SALE-1', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 2, disposition: 'RESTOCK' }],
      cashSessionId: sessionId, reason: 'Exceso', idempotencyKey: 'refund-too-much'
    })).rejects.toThrow()
    expect(await stock()).toBe(9)
    expect(await balance()).toBe('11000000')
  })

  it('una cancelación total devuelve todo el dinero y el stock de la venta', async () => {
    expect(await sell('SALE-2', 3)).toMatchObject({ success: true })
    expect(await stock()).toBe(6)
    expect(await balance()).toBe('14000000')

    const view = await lazy().cancellations.request({
      saleReference: 'SALE-2', reason: 'Pedido equivocado', idempotencyKey: 'cancel-1',
      disposition: 'RESTOCK', cashSessionId: sessionId
    })

    expect(view.operationPhase).toBe('RECORDED_CASH')
    expect(await stock()).toBe(9)
    expect(await balance()).toBe('11000000')
  })

  it('el panel comercial muestra bruto, devoluciones y neto que cuadran con la caja', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const dashboard = new SequelizeDashboardCommercialRepository(sandbox.db.tenant)
    const now = Date.now()
    const filter = {
      startAt: new Date(now - 86_400_000).toISOString(),
      endAt: new Date(now + 86_400_000).toISOString(),
      timezone: 'America/Bogota'
    }
    // Sold: $20.000 + $30.000. Refunded: $10.000 + $30.000 (cancellation).
    const summary = await dashboard.getSummary(filter)

    expect(summary.grossRevenue.value).toBe(50000)
    expect(summary.refunds.value).toBe(40000)
    expect(summary.revenue.value).toBe(10000)
    // SALE-2 was cancelled in full: one effective sale out of two concluded.
    expect(summary.orders.value).toBe(1)
    expect(summary.grossOrders.value).toBe(2)
    expect(summary.fullyRefundedOrders.value).toBe(1)

    // Net revenue equals the cash that stayed in the drawer.
    const drawerGain = (Number(await balance()) - 10000000) / 100

    expect(summary.revenue.value).toBe(drawerGain)

    const trend = await dashboard.getSalesTrend(filter)

    expect(trend).toMatchObject({ totalRevenue: 10000, totalGrossRevenue: 50000, totalRefunds: 40000, totalOrders: 1 })
  })

  it('una devolución cuenta en el periodo en que se confirmó, también dentro del mismo día', async () => {
    const { SequelizeDashboardCommercialRepository } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
    const dashboard = new SequelizeDashboardCommercialRepository(sandbox.db.tenant)
    const [first] = await lazy().refunds.list('SALE-1')
    const confirmedAt = new Date(first.confirmedAt).getTime()
    // A period starting 1 ms after the partial refund must exclude it and
    // keep only the later cancellation ($30.000).
    const summary = await dashboard.getSummary({
      startAt: new Date(confirmedAt + 1).toISOString(),
      endAt: new Date(confirmedAt + 86_400_000).toISOString(),
      timezone: 'America/Bogota'
    })

    expect(summary.refunds.value).toBe(30000)
  })

  it('las ventas del día son netas de devoluciones', async () => {
    const { SequelizeSalesRepository } = require('../../sales/infrastructure/repositories/sequelize.controller.repository')
    const now = new Date()
    const total = await new SequelizeSalesRepository(sandbox.db.tenant).countSalesAmountToday(now, now)

    expect(total).toBe(10000)
  })

  it('el total histórico de ventas separa bruto, devoluciones y neto', async () => {
    const { SequelizeStockRepository } = require('../../stock/infrastructure/repositories/sequelize.controller.repository')
    const result = await new SequelizeStockRepository(sandbox.db.tenant).findTotalSales()

    expect(result).toMatchObject({ success: true, totalSales: 50000, totalRefunds: 40000, netTotal: 10000 })
  })

  it('la auditoría del kardex de una devolución lee solo los reintegros (índice parcial), no todo el kardex', async () => {
    const plan = await sandbox.db.connect().query(
      `EXPLAIN QUERY PLAN SELECT "id","pId","delta","type","meta" FROM "${sandbox.db.tenant}.stock_history" WHERE "type"='RESTOCK' AND "meta" LIKE '%x%' LIMIT 10001`,
      { type: 'SELECT' } as never) as unknown as Array<{ detail: string }>

    expect(plan.map(row => row.detail).join(' ')).toMatch(/USING INDEX shx_[0-9a-f]{12}_restock/)
  })

  describe('unidades vendidas tras devoluciones y cancelaciones', () => {
    const t = (name: string) => `"${sandbox.db.tenant}.${name}"`
    const q = async <R,>(sql: string, replacements: Record<string, unknown> = {}) =>
      await sandbox.db.connect().query(sql, { type: 'SELECT', replacements } as never) as unknown as R[]
    const total = async (): Promise<number> => {
      const { SequelizeStockRepository } = require('../../stock/infrastructure/repositories/sequelize.controller.repository')

      return await new SequelizeStockRepository(sandbox.db.tenant).findTotalProductsSold()
    }
    const column = async (): Promise<number> => {
      const { SequelizeProductRepository } = require('../../products/infrastructure/repositories/sequelize.controller.repository')
      const metrics = await new SequelizeProductRepository(sandbox.db.tenant).getListMetrics([productId], { sold: true, extras: false, availability: false })

      return metrics.get(productId)?.totalSold ?? -1
    }
    /** Independent oracle: line units of the concluded sales minus their completed refund units, from the raw tables. */
    const oracle = async (): Promise<{ sold: number, refunded: number }> => {
      const concluded = `SELECT ty."idStatus" FROM ${t('order_status_types')} ty WHERE ty."state" = 4`
      const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')
      const { salePartitionKeys, salePartitionTables } = require('../../status_order/infrastructure/persistence/sale-history.views')
      const port = sequelizeSqlPort(STORE, null, sandbox.db.connect())
      let sold = 0

      for (const part of await salePartitionTables(port, await salePartitionKeys(port, { all: true }))) {
        const [row] = await q<{ n: number | null }>(`SELECT SUM(l."quantity") AS n FROM ${part.line} l
          INNER JOIN ${t('sale_index')} x ON x."saleNo" = l."saleNo" AND x."partitionKey" = :k WHERE x."idStatus" IN (${concluded})`, { k: part.key })

        sold += Number(row?.n ?? 0)
      }
      const [refunded] = await q<{ n: number | null }>(`SELECT SUM(ri."quantity") AS n FROM ${t('sale_refunds')} r
        INNER JOIN ${t('sale_refund_items')} ri ON ri."refundId" = r."id" INNER JOIN ${t('sale_index')} x ON x."saleId" = r."saleId"
        WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (${concluded})`)

      return { sold, refunded: Number(refunded?.n ?? 0) }
    }
    const listenSales = () => {
      const { eventBus } = require('@shared/infrastructure/event-bus')
      const { CASH_MANAGEMENT_EVENT } = require('../domain/events/cash-management-changed.event')
      const topics: string[][] = []
      const off = eventBus.subscribe({ eventName: CASH_MANAGEMENT_EVENT, handler: (e: { payload: { topics: string[] } }) => { topics.push(e.payload.topics) } })

      return { topics, off }
    }

    it('la cancelación deja la venta concluida y se descuenta una sola vez (sin doble resta)', async () => {
      const states = await q<{ ref: string, state: number }>(`SELECT x."saleNo", ty."state" AS state, x."saleId" AS ref FROM ${t('sale_index')} x
        INNER JOIN ${t('order_status_types')} ty ON ty."idStatus" = x."idStatus"`)

      expect(states.map(s => Number(s.state))).toEqual([4, 4])
      expect(await oracle()).toEqual({ sold: 5, refunded: 4 })
      expect(await total()).toBe(1)
      expect(await column()).toBe(1)
    })

    it('devolución total y cancelación nuevas: total, columna y oráculo cuadran y se emite SALES', async () => {
      const { topics, off } = listenSales()

      try {
        expect(await sell('SALE-3', 2)).toMatchObject({ success: true })
        expect(await total()).toBe(3)
        const line = (await lazy().refunds.preview('SALE-3')).lines[0]
        const refund = await lazy().refunds.request({
          saleReference: 'SALE-3', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 2, disposition: 'DAMAGED' }],
          cashSessionId: sessionId, reason: 'Producto dañado', idempotencyKey: 'refund-3'
        })

        expect(refund.status).toBe('COMPLETED')
        expect(await total()).toBe(1)

        expect(await sell('SALE-4', 4)).toMatchObject({ success: true })
        await lazy().cancellations.request({
          saleReference: 'SALE-4', reason: 'Cliente se fue', idempotencyKey: 'cancel-4', disposition: 'NO_STOCK', cashSessionId: sessionId
        })
        await new Promise(resolve => setImmediate(resolve))
        const { sold, refunded } = await oracle()

        expect({ sold, refunded }).toEqual({ sold: 11, refunded: 10 })
        expect(await total()).toBe(1)
        expect(await column()).toBe(1)
        // venta, devolución, venta, cancelación: cada una publica SALES tras su commit
        expect(topics.filter(x => x.includes('SALES')).length).toBeGreaterThanOrEqual(4)
      } finally {
        off()
      }
    })

    it('mismo resultado con el rollup consolidado (franjas guardadas, no sucias)', async () => {
      const rollup = require('@modules/sales/infrastructure/persistence/sale-rollup')
      const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')

      await sandbox.db.connect().transaction(async (transaction: unknown) => {
        await rollup.refreshSaleRollup(sequelizeSqlPort(STORE, transaction, sandbox.db.connect()), Number.MAX_SAFE_INTEGER)
      })
      expect(await q(`SELECT "slot" FROM ${t('sale_rollup_dirty')}`)).toEqual([])
      expect(await total()).toBe(1)
      expect(await column()).toBe(1)
    })
  })

  it('el ranking de movimientos sale del acumulado del kardex y cuadra con el kardex crudo', async () => {
    const { SequelizeStockRepository } = require('../../stock/infrastructure/repositories/sequelize.controller.repository')
    const { hasKardexRollup } = require('../../stock/infrastructure/persistence/kardex-rollup')
    const t = (name: string) => `"${sandbox.db.tenant}.${name}"`
    const port = { query: async (sql: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(sql, { type: 'SELECT', replacements } as never), table: t }

    expect(await hasKardexRollup(port)).toBe(true)
    const [raw] = await sandbox.db.connect().query(`SELECT SUM(-h."delta") AS "n" FROM ${t('stock_history')} h WHERE h."pId" = :pId AND h."type" = 'DECREMENT'`,
      { type: 'SELECT', replacements: { pId: productId } } as never) as unknown as Array<{ n: number }>

    expect(Number(raw.n)).toBeGreaterThan(0)
    const ranking = await new SequelizeStockRepository(sandbox.db.tenant).findTopProductsMovements()

    expect(ranking).toEqual([{ productName: 'Hamburguesa', totalMovements: Number(raw.n), idProduct: productId }])
  })

  describe('conciliación de ventas por trimestre', () => {
    const t = (name: string) => `"${sandbox.db.tenant}.${name}"`
    const q = async <R,>(sql: string, replacements: Record<string, unknown> = {}) =>
      await sandbox.db.connect().query(sql, { type: 'SELECT', replacements } as never) as unknown as R[]

    it('trae cabecera, líneas y adicionales de cada venta concluida del rango, igual que las tablas crudas', async () => {
      const { DateTime } = require('luxon')
      const { dateRange } = require('../../sales_reconciliation/application/reconciliation')
      const { SequelizeReconciliationRepository } = require('../../sales_reconciliation/infrastructure/sequelize-reconciliation.repository')
      const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')
      const { salePartitionKeys, salePartitionTables } = require('../../status_order/infrastructure/persistence/sale-history.views')
      const today = DateTime.now().setZone('America/Bogota').toISODate()
      const range = dateRange(today, today)
      const [{ channel }] = await q<{ channel: number }>(`SELECT MIN(x."channel") AS channel FROM ${t('sale_index')} x`)
      // Independent oracle: concluded sales of the channel in the range, with their line quantities.
      const port = sequelizeSqlPort(STORE, null, sandbox.db.connect())
      const expected = new Map<string, number[]>()

      for (const part of await salePartitionTables(port, await salePartitionKeys(port, { all: true }))) {
        const rows = await q<{ ref: string, quantity: number }>(`SELECT s."pCodeRef" AS ref, l."quantity" AS quantity FROM ${part.sale} s
          INNER JOIN ${part.line} l ON l."saleNo" = s."saleNo" INNER JOIN ${t('sale_index')} x ON x."saleId" = s."saleId"
          INNER JOIN ${t('order_status_types')} ty ON ty."idStatus" = x."idStatus"
          WHERE ty."state" = 4 AND x."channel" = :channel AND x."createdAtMs" >= :from AND x."createdAtMs" < :to`,
        { channel, from: range.start.getTime(), to: range.endExclusive.getTime() })

        for (const row of rows) expected.set(row.ref, [...(expected.get(row.ref) ?? []), Number(row.quantity)])
      }
      expect(expected.size).toBeGreaterThanOrEqual(2)

      const snapshots = await new SequelizeReconciliationRepository(STORE).load(range, channel)

      expect(new Map(snapshots.map((sale: { pCodeRef: string, lines: Array<{ cantProducts: number }> }) =>
        [sale.pCodeRef, sale.lines.map(line => Number(line.cantProducts))]))).toEqual(expected)
      for (const sale of snapshots) {
        expect(sale.sourceIssues).toEqual([])
        expect(sale).not.toHaveProperty('saleNo')
        expect(sale).not.toHaveProperty('partitionKey')
        expect(sale.lines.every((line: { products: unknown }) => line.products !== null)).toBe(true)
      }
    })
  })

})
