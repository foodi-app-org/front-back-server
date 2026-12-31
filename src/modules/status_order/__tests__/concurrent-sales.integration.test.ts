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

    expect(rejected).toMatchObject({ success: false, errors: [expect.objectContaining({ path: ['pendingSaleId'], type: 'pendingSale.ALREADY_CHARGED' })] })
    const winner = results[0].success ? 'PEND-1' : 'PEND-2'

    // El POS recibe la referencia de la venta que sí cobró la orden.
    expect(rejected.errors[0].context).toMatchObject({ key: 'saleReference', label: winner })
    expect(rejected.message).toContain(winner)
    const loser = winner === 'PEND-1' ? 'PEND-2' : 'PEND-1'

    expect(await (require('./support/seed-sale') as typeof import('./support/seed-sale')).saleIndexRows(STORE, '"pCodeRef" = :loser', { loser })).toHaveLength(0)
    expect(await stock('A')).toBe(before.a - 1)
    expect(await balance()).toBe(before.cash + BigInt(10000 * 100))
    const [order] = await PendingSalesFactory(STORE).list({ statuses: ['COMPLETED'] })

    expect(order).toMatchObject({ id: 'order_dup_0001', saleReference: winner })
    // Un tercer cobro posterior, y uno sobre una orden inexistente, también se rechazan.
    expect(await sell('PEND-3', ['A'], { pendingSaleId: 'order_dup_0001' })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'pendingSale.ALREADY_CHARGED' })] })
    expect(await sell('PEND-4', ['A'], { pendingSaleId: 'order_missing' })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'pendingSale.NOT_FOUND' })] })
    expect(await balance()).toBe(before.cash + BigInt(10000 * 100))
  })

  it('carrito viejo: si otro equipo agregó productos a la orden, cobrar la versión leída se rechaza sin cobrar ni perder nada', async () => {
    const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')
    const cart = (keys: Array<'A' | 'B'>) => ({
      id: 'order_old_0001', ticket: 'ESP-V9', itemCount: keys.length, total: String(keys.reduce((sum, k) => sum + product[k].price, 0)),
      snapshot: JSON.stringify({ products: keys.map(k => ({ pId: product[k].id, pName: `Producto ${k}`, ProQuantity: 1, ProPrice: product[k].price })), values: {} })
    })
    const service = PendingSalesFactory(STORE)

    await service.save(cart(['A']), cashier.id)
    const read = await service.claim('order_old_0001', cashier.id)
    // La misma cajera, en otro equipo, agrega B y guarda.
    const updated = await service.save({ ...cart(['A', 'B']), expectedVersion: read.version }, cashier.id)
    const before = { a: await stock('A'), b: await stock('B'), cash: await balance() }

    expect(await sell('OLD-1', ['A'], { pendingSaleId: 'order_old_0001', expectedPendingSaleVersion: read.version }))
      .toMatchObject({ success: false, errors: [expect.objectContaining({ path: ['pendingSaleId'], type: 'pendingSale.CONFLICT' })] })
    expect({ a: await stock('A'), b: await stock('B'), cash: await balance() }).toEqual(before)
    expect((await service.list()).find((o: { id: string }) => o.id === 'order_old_0001')).toEqual(updated)
    // Con la versión vigente se cobra completa; el reintento de esa venta no vuelve a cobrar.
    const charge = () => sell('OLD-2', ['A', 'B'], { pendingSaleId: 'order_old_0001', expectedPendingSaleVersion: updated.version })

    expect(await charge()).toMatchObject({ success: true })
    expect(await charge()).toMatchObject({ success: true, message: 'Sale already registered' })
    expect({ a: await stock('A'), b: await stock('B'), cash: await balance() }).toEqual({ a: before.a - 1, b: before.b - 1, cash: before.cash + BigInt(14000 * 100) })
  })

  it('un cliente anterior que no envía la versión sigue cobrando la orden', async () => {
    const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')

    await PendingSalesFactory(STORE).save({ id: 'order_old_0002', ticket: 'ESP-V8', itemCount: 1, total: '4000',
      snapshot: JSON.stringify({ products: [{ pId: product.B.id, pName: 'Producto B', ProQuantity: 1, ProPrice: 4000 }], values: {} }) }, cashier.id)
    expect(await sell('OLD-3', ['B'], { pendingSaleId: 'order_old_0002' })).toMatchObject({ success: true })
  })

  it('createOrder avisa solo al comercio de la sesión, aunque el cliente mande otro; sin sesión no avisa', async () => {
    const publish = jest.fn(async (..._args: unknown[]) => undefined)
    const args = { idStore: 'otro-comercio', pdpId: 'x', totalProductsPrice: 1, unidProducts: 1 }
    const created = await lazy().orders.Mutation.createOrder(null, args, { ...context, pubsub: { publish } })

    expect(created.idStore).toBe(STORE)
    expect(publish.mock.calls).toEqual([['newStoreOrder', { newStoreOrder: expect.objectContaining({ idStore: STORE }) }]])
    await expect(lazy().orders.Mutation.createOrder(null, args, { pubsub: { publish } })).rejects.toThrow()
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('vender a un cliente y eliminarlo a la vez: nunca queda una venta de un cliente eliminado', async () => {
    const { SequelizeClientsRepository } = require('../../clients/infrastructure/repositories/sequelize.controller.repository')
    const { DeleteClientUseCase } = require('../../clients/application/use-cases/delete-client.usecase')
    const { SetClientStatusUseCase } = require('../../clients/application/use-cases/set-client-status.usecase')
    const clients = sandbox.db.models.Client.schema(sandbox.db.tenant)
    const { partitionRouter } = require('@modules/partitioning/main/partition-catalog')
    const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')
    const repository = new SequelizeClientsRepository(sandbox.db.tenant)
    const salesOf = async (cliId: string): Promise<number> => await repository.countSalesReferencing(cliId)

    expect((await partitionRouter.forRange(sequelizeSqlPort(STORE), 'sale', null, null)).length).toBeGreaterThan(0)
    const seen = new Set<string>()

    for (const [i, first] of ['sale', 'delete', 'sale-midway'].entries()) {
      const cliId = `eeeeeeee-0000-4000-8000-00000000000${i}`

      await clients.create({ cliId, idStore: STORE, clientName: `Cliente ${i}`, clState: 1 })
      const sale = () => sell(`CLI-${i}`, ['A'], { id: cliId })
      // «midway»: la venta entra justo después de que el borrado leyó al cliente y antes de que escriba.
      let midway: Promise<{ success: boolean }> | null = null
      const racing = Object.create(repository)

      racing.findAnyById = async (id: string) => { const found = await repository.findAnyById(id)

 if (first === 'sale-midway') midway = Promise.resolve(await sale())

 return found }
      const remove = () => new DeleteClientUseCase(racing).execute(STORE, cliId)
      const [a, b] = first === 'sale' ? await Promise.all([sale(), remove()]) : first === 'delete' ? (await Promise.all([remove(), sale()])).reverse() : [null, await remove()]
      const sold = (a ?? await midway) as { success: boolean, errors?: unknown }
      const removed = b as { success: boolean, code?: string }

      expect([sold.success, removed.success].filter(Boolean)).toHaveLength(1)
      const state = Number((await clients.findOne({ where: { cliId } })).get('clState'))

      expect([await salesOf(cliId), state]).toEqual(sold.success ? [1, 1] : [0, -1])
      if (sold.success) expect(removed.code).toBe('HAS_HISTORY')
      seen.add(sold.success ? 'sold' : 'removed')
    }
    expect(seen.has('sold')).toBe(true)

    // Eliminado: la venta se rechaza sin cobrar y dice qué hacer; reactivarlo en paralelo no lo revive.
    const cliId = 'eeeeeeee-0000-4000-8000-000000000009'

    await clients.create({ cliId, idStore: STORE, clientName: 'Fuera', clState: 0 })
    // Desactivado sí se puede cobrar (una cuenta que ya lo tenía).
    expect(await sell('CLI-7', ['A'], { id: cliId })).toMatchObject({ success: true })
    await clients.update({ clState: -1 }, { where: { cliId } })
    const before = { stock: await stock('A'), cash: await balance() }

    expect(await sell('CLI-9', ['A'], { id: cliId })).toMatchObject({ success: false, message: expect.stringContaining('fue eliminado'), errors: [expect.objectContaining({ type: 'client.deleted' })] })
    expect({ stock: await stock('A'), cash: await balance() }).toEqual(before)
    const stale = Object.create(repository)

    stale.findAnyById = async (id: string) => Object.assign(await repository.findAnyById(id), { clState: 0 })
    expect(await new SetClientStatusUseCase(stale).execute(STORE, cliId, 1)).toMatchObject({ success: false, code: 'NOT_FOUND' })
    expect(Number((await clients.findOne({ where: { cliId } })).get('clState'))).toBe(-1)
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
