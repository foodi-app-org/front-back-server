/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Devolución en efectivo desde una sesión B de un cobro hecho en la sesión A ya cerrada:
 * B debe poder arquearse y cerrarse, y su reporte no debe marcar REFUND_ORPHAN.
 */
const STORE = 'store-cross-session-refund-it'
const cashier = { id: 'cashier-x', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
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

describe('Devolución de un cobro de otra sesión — cierre de caja', () => {
  let cashMethodId: string
  let productId: string
  const registers: string[] = []

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()

    for (const code of ['CAJA-A', 'CAJA-B', 'CAJA-C']) {
      registers.push((await cash.operations.saveRegister({
        code, name: code, defaultFloat: '100000.00', minimumFloat: '50000.00',
        closingTolerance: '0.00', blindCountRequired: false, active: true
      })).id)
    }
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Arepa', pCode: 'ARE-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 50
    })

    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const open = async (registerId: string, key: string) => (await lazy().cash.operations.open({
    registerId, details: [{ denominationMinor: '5000000', quantity: 2 }],
    source: 'TREASURY', reference: 'Fondo', idempotencyKey: key, selectedPaymentMethodIds: [cashMethodId]
  })).id as string
  const close = async (sessionId: string, details: Array<{ denominationMinor: string; quantity: number }>, key: string, retained = '50000.00') => {
    const ops = lazy().cash.operations
    let s = await ops.getSession(sessionId)

    await ops.begin(sessionId, s.version)
    s = await ops.getSession(sessionId)
    await ops.count({ sessionId, phase: 'CLOSING', version: s.version, details, idempotencyKey: `count-${key}` })
    s = await ops.getSession(sessionId)

    return ops.finalize({ sessionId, version: s.version, retained, destination: 'Caja fuerte',
      confirmedTransfer: true, idempotencyKey: `close-${key}`, reason: null })
  }
  const sell = async (ref: string, quantity: number, cashSessionId: string) => {
    const total = (PRICE * quantity).toFixed(2)

    expect(await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)).toMatchObject({ success: true })
  }

  it('B cierra y su reporte no marca la devolución como huérfana', async () => {
    const sessionA = await open(registers[0], 'open-a')
    const total = PRICE.toFixed(2)
    const sale = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: 'CART-X1', refCodePid: 'REF-X1', cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'X-1', shoppingCartRefCode: 'CART-X1', payId: cashMethodId, cashSessionId: sessionA,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: 'pay-x1', confirmed: true }
    }, context)

    expect(sale).toMatchObject({ success: true })
    expect(await close(sessionA, [{ denominationMinor: '5000000', quantity: 2 }, { denominationMinor: '1000000', quantity: 1 }], 'a'))
      .toMatchObject({ status: 'CLOSED' })

    const sessionB = await open(registers[1], 'open-b')

    // getRefundCashOptions con SQL real: la sesión A (cerrada) no aparece; B es elegible con su caja.
    expect(await lazy().refunds.cashOptions({ saleReference: 'X-1', scope: 'FULL_REMAINING' }, true)).toEqual([{
      sessionId: sessionB, registerId: registers[1], registerName: 'CAJA-B', eligible: true, reason: null, cashMinor: String(PRICE * 100),
      sufficient: true, expectedBalanceMinor: '10000000', balanceAfterMinor: String(10000000 - PRICE * 100)
    }])
    const refund = await lazy().refunds.request({ saleReference: 'X-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      cashSessionId: sessionB, reason: 'Cliente devolvió', idempotencyKey: 'x1-refund' })

    expect(refund.status).toBe('COMPLETED')

    // settleCash usa la regla única de caja: saldo insuficiente en B y caja de otro operador
    // (el operador se valida antes que el efectivo cotizado: no revela importes de otra caja).
    const sessionC = await open(registers[2], 'open-c')

    await sell('X-2', 15, sessionC)
    await expect(lazy().refunds.request({ saleReference: 'X-2', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      cashSessionId: sessionB, reason: 'Excede', idempotencyKey: 'x2-b' })).rejects.toMatchObject({ code: 'REFUND_CASH_INSUFFICIENT' })
    const other = require('../main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'cashier-y', storeId: STORE }).refunds

    await expect(other.request({ saleReference: 'X-2', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      cashSessionId: sessionC, reason: 'Ajena', idempotencyKey: 'x2-c', expectedCashMinor: '1' })).rejects.toMatchObject({ code: 'REFUND_CASH_OPERATOR' })

    // Saldo B: 100.000 - 10.000 = 90.000 → 1×50.000 + 4×10.000.
    const before = await lazy().cash.operations.report(sessionB)

    expect(before.issues).toEqual([])
    const closed = await close(sessionB, [{ denominationMinor: '5000000', quantity: 1 }, { denominationMinor: '1000000', quantity: 4 }], 'b')

    expect(closed).toMatchObject({ status: 'CLOSED', varianceMinor: '0' })
    const report = await lazy().cash.operations.report(sessionB)

    expect(report.issues).toEqual([])
    // El cobro original (sesión A) no suma a los totales de B.
    expect(report.byPayment).toEqual([expect.objectContaining({ kind: 'CASH', appliedMinor: String(-PRICE * 100), count: 1 })])
  })
})
