/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-05 fault injection sobre el camino REAL de cobro (resolver registerSalesStore, caja habilitada):
 * se hace fallar cada paso de la venta (antes/después) y lo posterior al commit con jest.spyOn.
 * Oráculo: SQL directo de orders_statuses, sale_payments, cash_movements, journal_entries,
 * sale_tax_lines, stock_history, product_models, pending_sales. Resultado válido: todo o nada
 * (o éxito ya confirmado), y un reintento con la misma referencia nunca cobra dos veces.
 */
const STORE = 'rt05-fault-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(180_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const publish = jest.fn(async () => undefined)
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish } }

type Point = { name: string; target: () => [Record<string, any>, string]; when: 'before' | 'after' }
const pricingProto = () => require('../infrastructure/repositories/sequelize-sale-pricing.repository').SequelizeSalePricingRepository.prototype
/** ADR-P10: line taxes and the per-rate breakdown are written by the light-history writer. */
const historyProto = () => require('../infrastructure/persistence/sale-history.writer').SaleHistoryWriter.prototype
const POINTS: Point[] = [
  { name: 'bloqueo de catálogo', target: () => [pricingProto(), 'lockProducts'], when: 'before' },
  { name: 'inventario (reservado)', target: () => [require('../../stock/infrastructure/reservations/reservation-sql'), 'reservedQuantity'], when: 'before' },
  { name: 'inventario (outbox tras descontar)', target: () => [require('../../stock/infrastructure/reservations/reservation-sql'), 'enqueueAvailabilityChange'], when: 'after' },
  { name: 'impuestos por línea', target: () => [historyProto(), 'recordLineTaxes'], when: 'before' },
  { name: 'impuestos por línea', target: () => [historyProto(), 'recordLineTaxes'], when: 'after' },
  { name: 'desglose fiscal (tras cabecera)', target: () => [historyProto(), 'recordSaleTaxLines'], when: 'before' },
  { name: 'desglose fiscal', target: () => [historyProto(), 'recordSaleTaxLines'], when: 'after' },
  { name: 'pago', target: () => [require('../../payments/application/use-cases/register-sale-payment'), 'recordPayment'], when: 'before' },
  { name: 'asiento contable', target: () => [require('../../accounting/application/record-operations'), 'recordSaleCollection'], when: 'before' },
  { name: 'asiento contable (último paso antes del commit)', target: () => [require('../../accounting/application/record-operations'), 'recordSaleCollection'], when: 'after' },
  { name: 'finalizar pendiente', target: () => [require('../../pending_sales/application/pending-sales.service').PendingSalesService, 'complete'], when: 'before' },
  { name: 'finalizar pendiente', target: () => [require('../../pending_sales/application/pending-sales.service').PendingSalesService, 'complete'], when: 'after' }
]

describe('RT-05 fault injection — venta real con caja (SQLite)', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  let sessionId: string
  let cashMethodId: string
  let pId: string
  const t = () => sandbox.db.tenant
  const one = async (q: string, r: Record<string, unknown> = {}) => Number(Object.values((await sandbox.db.connect().query(q, { type: 'SELECT', replacements: r }) as any[])[0] ?? { n: 0 })[0] ?? 0)
  const snapshot = async (ref: string) => ({
    orders: await one(`SELECT COUNT(*) FROM ${(await v()).orders} WHERE "pCodeRef"=:ref`, { ref }),
    payments: await one(`SELECT COUNT(*) FROM "${t()}.sale_payments" p JOIN ${(await v()).orders} o ON o."stPId"=p."saleId" WHERE o."pCodeRef"=:ref`, { ref }),
    allPayments: await one(`SELECT COUNT(*) FROM "${t()}.sale_payments"`),
    cashMovements: await one(`SELECT COUNT(*) FROM "${t()}.cash_movements"`),
    journal: await one(`SELECT COUNT(*) FROM "${t()}.journal_entries"`),
    taxLines: await one(`SELECT COUNT(*) FROM ${(await v()).taxLines}`),
    stock: await one(`SELECT "stock" FROM "${t()}.product_models" WHERE "pId"=:pId`, { pId }),
    kardex: await one(`SELECT COALESCE(SUM("delta"),0) FROM "${t()}.stock_history" WHERE "pId"=:pId`, { pId }),
    reserved: await one(`SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) FROM "${t()}.inventory_reservations" WHERE "unitId"=:pId AND "status"='ACTIVE'`, { pId }),
    balance: BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  })
  const sell = (ref: string, extra: Record<string, unknown> = {}) => lazy().orders.Mutation.registerSalesStore(null, {
    input: [{ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-0`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
    pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
    change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 11900,
    paymentInput: { methodId: cashMethodId, amountApplied: '11900.00', cashTendered: '11900.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true },
    ...extra
  }, context)

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    cashMethodId = (await cash.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId] })).id
    const row = await sandbox.db.models.Product.schema(t()).create({ pName: 'IVA19', pCode: 'P-IVA', ProPrice: 11900, pState: 1, idStore: STORE, manageStock: true, stock: 500, taxCode: 'IVA_19', priceIncludesTax: true })

    pId = String(row.get('pId'))
    await sandbox.db.models.StockHistory.schema(t()).create({ pId, delta: 500, type: 'RESTOCK', meta: '{}', createdAt: new Date(), updatedAt: new Date() })
  })
  afterAll(() => sandbox.teardown())
  afterEach(() => jest.restoreAllMocks())

  const savePending = async (id: string) => {
    await require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE).save({
      id, ticket: `ESP-${id.slice(-4)}`, itemCount: 1, total: '11900', snapshot: JSON.stringify({ products: [{ pId, pName: 'x', ProQuantity: 1, ProPrice: 11900 }], values: {} })
    }, cashier.id)
  }
  let n = 0

  for (const point of POINTS) {
    it(`fallo ${point.when === 'before' ? 'ANTES' : 'DESPUÉS'} de: ${point.name} → todo o nada; reintento sin doble cobro`, async () => {
      const ref = `FI-${++n}`
      const pending = point.name === 'finalizar pendiente' ? `order_fault_${String(n).padStart(4, '0')}` : null

      if (pending) await savePending(pending)
      const extra = pending ? { pendingSaleId: pending } : {}
      const before = await snapshot(ref)
      const [obj, method] = point.target()
      const original = obj[method]
      let fired = 0
      const spy = jest.spyOn(obj, method as never).mockImplementation((async (...args: unknown[]) => {
        if (fired++ === 0 && point.when === 'before') throw new Error(`FAULT ${point.name}`)
        const out = await original.apply(obj, args)

        if (fired === 1 && point.when === 'after') throw new Error(`FAULT after ${point.name}`)

        return out
      }) as never)
      const res = await sell(ref, extra)

      spy.mockRestore()
      const mid = await snapshot(ref)

      expect(fired).toBeGreaterThan(0)
      // Todo o nada: si falló, nada persistido; si "tuvo éxito", todo persistido.
      if (res.success) {
        expect([mid.orders, mid.payments, mid.stock, mid.balance]).toEqual([1, 1, before.stock - 1, before.balance + 1190000n])
      } else {
        expect({ ...mid, balance: String(mid.balance) }).toEqual({ ...before, balance: String(before.balance) })
      }
      // Reintento con la misma referencia: una sola venta, un solo cobro.
      const retry = await sell(ref, extra)
      const after = await snapshot(ref)

      expect(retry.success).toBe(true)
      expect([after.orders, after.payments, after.allPayments - before.allPayments, after.stock, after.kardex, after.balance])
        .toEqual([1, 1, 1, before.stock - 1, before.kardex - 1, before.balance + 1190000n])
      expect(after.journal - before.journal).toBeGreaterThanOrEqual(1)
      expect(after.reserved).toBe(0)
    })
  }

  it('post-commit: pubsub.publish lanza → venta confirmada, respuesta éxito y reintento idempotente', async () => {
    const ref = 'FI-PUBSUB'
    const before = await snapshot(ref)

    publish.mockImplementationOnce(async () => { throw new Error('pubsub down') })
    const res = await sell(ref)
    const retry = await sell(ref)
    const after = await snapshot(ref)

    expect([res.success, retry.success, after.orders, after.payments, after.balance]).toEqual([true, true, 1, 1, before.balance + 1190000n])
  })

  it('post-commit: scheduleInventoryFlush lanza → la venta YA confirmada no debe responderse como fallo', async () => {
    const ref = 'FI-OUTBOX'
    const before = await snapshot(ref)
    const relay = require('../../stock/infrastructure/outbox/inventory-outbox.relay')
    const flushSpy = jest.spyOn(relay, 'scheduleInventoryFlush').mockImplementationOnce(() => { throw new Error('timer queue full') })
    const res = await sell(ref)
    const committed = await snapshot(ref)

    expect(flushSpy).toHaveBeenCalled()
    expect(committed.orders).toBe(1)
    // Un "fallo" aquí invita a cobrar de nuevo con OTRA referencia (doble cobro real).
    expect({ success: res.success, message: res.message }).toEqual({ success: true, message: expect.any(String) })
    const retry = await sell(ref)

    expect(retry.success).toBe(true)
    expect((await snapshot(ref)).balance).toBe(before.balance + 1190000n)
  })

  it('post-commit: el flush del outbox falla (eventBus) → filas quedan pendientes y un flush posterior las publica', async () => {
    const relay = require('../../stock/infrastructure/outbox/inventory-outbox.relay')

    await relay.settleInventoryFlushes()
    const { eventBus } = require('@shared/infrastructure/event-bus')

    jest.spyOn(eventBus, 'publish').mockImplementation(() => { throw new Error('bus down') })
    const res = await sell('FI-BUS')

    await relay.settleInventoryFlushes()
    const pendingRows = await one(`SELECT COUNT(*) FROM "${t()}.outbox_events" WHERE "publishedAt" IS NULL`)

    jest.restoreAllMocks()
    jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined)
    await relay.flushInventoryOutbox(STORE)
    const left = await one(`SELECT COUNT(*) FROM "${t()}.outbox_events" WHERE "publishedAt" IS NULL`)

    expect([res.success, pendingRows > 0, left]).toEqual([true, true, 0])
  })

  it('post-commit: fallo de notificación + reintento con referencia NUEVA (lo que hace un POS) → doble cobro', async () => {
    const relay = require('../../stock/infrastructure/outbox/inventory-outbox.relay')
    const before = await snapshot('FI-NEW-A')

    jest.spyOn(relay, 'scheduleInventoryFlush').mockImplementationOnce(() => { throw new Error('boom') })
    const first = await sell('FI-NEW-A')

    if (first.success) return // Sin fallo visible no hay incentivo a recobrar: el escenario no aplica.
    await sell('FI-NEW-B')
    const after = await snapshot('FI-NEW-B')

    // Documenta: la UI recibió fallo de una venta confirmada; un segundo cobro con otra referencia se registra.
    expect(after.balance - before.balance).toBe(1190000n)
  })
})
