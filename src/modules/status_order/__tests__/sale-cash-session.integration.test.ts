/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Cobrar exige la caja abierta del propio cajero: con la de otro, en cierre o cerrada no queda venta, pago ni descuento de existencias. */
const STORE = 'store-sale-cash-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const contextOf = (id: string) => ({ restaurant: STORE, User: { id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Cobro según el estado de la caja — integración SQLite', () => {
  const cashOf = (id: string) => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory({ id, storeId: STORE }).operations
  let sessionId: string
  let cashId: string
  let productId: string
  const count = async (table: string) => Number(((await sandbox.db.connect().query(`SELECT COUNT(*) AS "n" FROM "${sandbox.db.tenant}.${table}"`, { type: 'SELECT' })) as Array<{ n: number }>)[0].n)
  const state = async () => ({
    sales: await count('sale_index'), payments: await count('sale_payments'), entries: await count('journal_entries'),
    stock: Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(productId)).get('stock')),
    balance: String((await cashOf(cashier.id).getSession(sessionId)).expectedBalanceMinor)
  })
  const sell = (ref: string, actor = cashier.id) => require('../interfaces/graphql/resolvers/order.resolver').orderResolvers.Mutation.registerSalesStore(null, {
    input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
    pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 10000,
    paymentInput: { methodId: cashId, amountApplied: '10000.00', cashTendered: '10000.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
  }, contextOf(actor))

  beforeAll(async () => {
    await sandbox.setup()
    const services = require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier)
    const register = await services.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true
    })

    cashId = (await services.financialMethodReader.findAll(STORE)).find((m: { financialKind: string }) => m.financialKind === 'CASH').payId
    sessionId = (await services.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY',
      reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashId]
    })).id
    productId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Arepa', pCode: 'AR-1', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 10
    })).get('pId'))
  })
  afterAll(() => sandbox.teardown())

  it('caja de otro cajero, en cierre y cerrada: rechazo definitivo con su motivo y sin rastro', async () => {
    expect(await sell('OK-1')).toMatchObject({ success: true })
    const before = await state()

    expect(before).toMatchObject({ sales: 1, payments: 1, stock: 9, balance: '11000000' })

    expect(await sell('OTHER-1', 'cashier-2')).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'SESSION_OPERATOR_MISMATCH' })] })
    expect(await state()).toEqual(before)

    const operations = cashOf(cashier.id)

    await operations.begin(sessionId, (await operations.getSession(sessionId)).version)
    expect((await operations.getSession(sessionId)).status).toBe('CLOSING')
    expect(await sell('CLOSING-1')).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'SESSION_NOT_OPEN' })] })
    expect(await state()).toEqual(before)

    await operations.count({ sessionId, phase: 'CLOSING', version: (await operations.getSession(sessionId)).version, idempotencyKey: 'count-1',
      details: [{ denominationMinor: '5000000', quantity: 2 }, { denominationMinor: '1000000', quantity: 1 }] })
    await operations.finalize({ sessionId, version: (await operations.getSession(sessionId)).version, retained: '110000.00', confirmedTransfer: true, idempotencyKey: 'close-1' })
    expect((await operations.getSession(sessionId)).status).toBe('CLOSED')
    const { balance: _closedBalance, ...closed } = await state()

    expect(await sell('CLOSED-1')).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'SESSION_NOT_OPEN' })] })
    expect(await state()).toMatchObject(closed)
    expect(closed).toMatchObject({ sales: 1, payments: 1, stock: 9 })
    // La venta anterior se sigue reconociendo tras el cierre: el reintento no cobra otra vez.
    expect(await sell('OK-1')).toMatchObject({ success: true, message: 'Sale already registered' })
    expect(await state()).toMatchObject(closed)
  })
})
