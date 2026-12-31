/** @jest-environment node */
import { performanceIndexName } from '@shared/infrastructure/db/sequelize/migrations/performance-index'
import { QueryTypes } from 'sequelize'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * R1: comercio cuyo `stock_history` aún no tiene las columnas de origen (migración 20261201172100 sin correr).
 * La venta y la devolución con reintegro funcionan y dejan el kardex sin origen; cuando la migración corre
 * después, el siguiente movimiento ya lo escribe sin reiniciar el proceso.
 */
const STORE = 'store-kardex-legacy-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const SOURCE = ['sourceDocType', 'sourceDocId']
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Kardex sin columnas de origen — venta y devolución (SQLite)', () => {
  let sessionId: string
  let cashMethodId: string
  let productId: string
  const db = () => sandbox.db.connect()
  const history = () => db().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."stock_history"` : `"${sandbox.db.tenant}.stock_history"`
  const kardex = async () => await db().query(`SELECT * FROM ${history()} WHERE "pId"=:id ORDER BY "createdAt","type"`,
    { replacements: { id: productId }, type: QueryTypes.SELECT }) as Array<Record<string, unknown>>
  const summary = async () => (await kardex()).map(row => [row.type, Number(row.delta), row.sourceDocType ?? null, row.sourceDocId ?? null])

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
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Empanada', pCode: 'EMP-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 50
    })

    productId = String(product.get('pId'))
    // Estado previo a la migración 20261201172100, antes del primer movimiento.
    // Un comercio en ese estado tampoco tiene el índice sobre esas columnas (SQLite no deja quitar una columna indexada).
    await db().query(`DROP INDEX IF EXISTS "${performanceIndexName(sandbox.db.tenant, 'shx', 'source')}"`)
    for (const column of SOURCE) await db().query(`ALTER TABLE ${history()} DROP COLUMN "${column}"`)
  })
  afterAll(() => sandbox.teardown())

  const stock = async () => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(productId)).get('stock'))
  const sell = async (ref: string, quantity: number) => {
    const total = (PRICE * quantity).toFixed(2)

    return await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)
  }
  const refundOne = async (ref: string, key: string) => {
    const line = (await lazy().refunds.preview(ref)).lines[0]

    return await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Sobró', idempotencyKey: key })
  }

  it('sin las columnas: la venta descuenta y la devolución reintegra; el kardex queda sin origen', async () => {
    expect(Object.keys((await db().getQueryInterface().describeTable({ tableName: 'stock_history', schema: sandbox.db.tenant })))).not.toEqual(expect.arrayContaining(SOURCE))
    expect(await sell('L-1', 3)).toMatchObject({ success: true })
    expect(await stock()).toBe(47)
    const refund = await refundOne('L-1', 'l1-a')

    expect(refund.status).toBe('COMPLETED')
    expect(await stock()).toBe(48)
    const rows = await kardex()

    expect(rows.map(row => [row.type, Number(row.delta)]).sort()).toEqual([['DECREMENT', -3], ['RESTOCK', 1]])
    for (const row of rows) for (const column of SOURCE) expect(row).not.toHaveProperty(column)
    expect(String(rows.find(row => row.type === 'RESTOCK')?.meta)).toContain(refund.id)
  })

  it('la migración corre después: el siguiente movimiento ya escribe el origen, sin reiniciar', async () => {
    await db().query(`ALTER TABLE ${history()} ADD COLUMN "sourceDocType" VARCHAR(40)`)
    await db().query(`ALTER TABLE ${history()} ADD COLUMN "sourceDocId" VARCHAR(36)`)
    expect(await sell('L-2', 2)).toMatchObject({ success: true })
    const refund = await refundOne('L-2', 'l2-a')

    expect(refund.status).toBe('COMPLETED')
    expect(await stock()).toBe(47)
    // Las filas anteriores siguen sin origen; el orden entre filas no es parte del contrato.
    const rows = await summary()

    expect(rows).toHaveLength(4)
    expect(rows).toEqual(expect.arrayContaining([
      ['DECREMENT', -3, null, null], ['RESTOCK', 1, null, null],
      ['DECREMENT', -2, 'SALE', 'L-2'], ['RESTOCK', 1, 'REFUND', refund.id]
    ]))
  })
})
