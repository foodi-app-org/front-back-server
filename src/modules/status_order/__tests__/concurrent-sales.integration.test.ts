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
  const sell = (ref: string, keys: Array<'A' | 'B'>) => {
    const totalNumber = keys.reduce((sum, k) => sum + product[k].price, 0)
    const total = totalNumber.toFixed(2)

    return lazy().orders.Mutation.registerSalesStore(null, {
      input: keys.map((k, i) => ({ pId: product[k].id, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`,
        cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: totalNumber,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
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
