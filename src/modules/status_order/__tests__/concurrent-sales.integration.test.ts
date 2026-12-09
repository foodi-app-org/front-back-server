/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Ventas simultáneas sobre un tenant real en SQLite (WAL): carritos A+B y B+A
 * a la vez. Ninguna venta se pierde por bloqueo, el stock y la caja cuadran,
 * y un reintento concurrente de la misma referencia no cobra dos veces.
 */
const STORE = 'store-concurrent-it'
const SALES = 12
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Ventas concurrentes — integración SQLite', () => {
  let sessionId: string
  let cashMethodId: string
  const product: Record<'A' | 'B', { id: string; price: number }> = { A: { id: '', price: 10000 }, B: { id: '', price: 4000 } }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)
    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })).id
    for (const key of ['A', 'B'] as const) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: product[key].price, pState: 1, idStore: STORE, manageStock: true, stock: 50
      })
      product[key].id = String(row.get('pId'))
    }
  })
  afterAll(() => sandbox.teardown())

  const stock = async (key: 'A' | 'B') =>
    Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(product[key].id)).get('stock'))
  const balance = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  const sell = (ref: string, keys: Array<'A' | 'B'>, extra: Record<string, unknown> = {}) => {
    const totalNumber = keys.reduce((sum, k) => sum + product[k].price, 0)
    const total = totalNumber.toFixed(2)

    return lazy().orders.Mutation.registerSalesStore(null, {
      input: keys.map((k, i) => ({ pId: product[k].id, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`,
        cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: totalNumber,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true },
      ...extra
    }, context)
  }

  it('doce ventas cruzadas A+B / B+A a la vez terminan todas y cuadran stock y caja', async () => {
    const before = { a: await stock('A'), b: await stock('B'), cash: await balance() }
    const results = await Promise.all(Array.from({ length: SALES }, (_, i) =>
      sell(`X-${i}`, i % 2 === 0 ? ['A', 'B'] : ['B', 'A'])))
    expect(results.map(r => [r.success, r.message])).toEqual(Array.from({ length: SALES }, () => [true, expect.any(String)]))
    expect(await stock('A')).toBe(before.a - SALES)
    expect(await stock('B')).toBe(before.b - SALES)
    expect(await balance()).toBe(before.cash + BigInt(SALES * 14000 * 100))
  })

  it('R2.02: dos cajeros cobran la misma orden en espera a la vez → una venta; la otra se rechaza sin crear venta', async () => {
    const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')
    await PendingSalesFactory(STORE).save({
      id: 'order_dup_0001', ticket: 'ESP-D1', itemCount: 1, total: '10000',
      snapshot: JSON.stringify({ products: [{ pId: product.A.id, pName: 'Producto A', ProQuantity: 1, ProPrice: 10000 }], values: {} })
    }, cashier.id)
    const before = { a: await stock('A'), cash: await balance() }
    const results = await Promise.all([
      sell('PEND-1', ['A'], { pendingSaleId: 'order_dup_0001' }),
      sell('PEND-2', ['A'], { pendingSaleId: 'order_dup_0001' })
    ])
    expect(results.filter(r => r.success)).toHaveLength(1)
    const rejected = results.find(r => !r.success)
    expect(rejected).toMatchObject({ success: false, errors: [expect.objectContaining({ path: ['pendingSaleId'], type: 'pendingSale.CLOSED' })] })
    const winner = results[0].success ? 'PEND-1' : 'PEND-2'
    const loser = winner === 'PEND-1' ? 'PEND-2' : 'PEND-1'
    expect(await (require('./support/seed-sale') as typeof import('./support/seed-sale')).saleIndexRows(STORE, '"pCodeRef" = :loser', { loser })).toHaveLength(0)
    expect(await stock('A')).toBe(before.a - 1)
    expect(await balance()).toBe(before.cash + BigInt(10000 * 100))
    const [order] = await PendingSalesFactory(STORE).list({ statuses: ['COMPLETED'] })
    expect(order).toMatchObject({ id: 'order_dup_0001', saleReference: winner })
    // Un tercer cobro posterior, y uno sobre una orden inexistente, también se rechazan.
    expect(await sell('PEND-3', ['A'], { pendingSaleId: 'order_dup_0001' })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'pendingSale.CLOSED' })] })
    expect(await sell('PEND-4', ['A'], { pendingSaleId: 'order_missing' })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'pendingSale.NOT_FOUND' })] })
    expect(await balance()).toBe(before.cash + BigInt(10000 * 100))
  })

  it('dos envíos simultáneos de la misma venta cobran una sola vez', async () => {
    const before = { a: await stock('A'), cash: await balance() }
    const [first, second] = await Promise.all([sell('DUP-1', ['A']), sell('DUP-1', ['A'])])
    const ok = [first, second].filter(r => r.success)
    expect(ok.length).toBeGreaterThanOrEqual(1)
    // Whatever the second attempt answers, it never adds a second charge.
    expect(await stock('A')).toBe(before.a - 1)
    expect(await balance()).toBe(before.cash + BigInt(10000 * 100))
    // A later retry is recognized as the same sale.
    expect(await sell('DUP-1', ['A'])).toMatchObject({ success: true, message: 'Sale already registered' })
  })
})
