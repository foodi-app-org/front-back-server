/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { GRACE_MS } from '../domain/notification-policy'

const STORE = '5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b'
const actor = { id: '6c1b5d2f-8e43-4a97-8b22-3d4e5f6a7b8c', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const PRICE = 10_000

jest.setTimeout(180_000)

/** Ventas cobradas, canceladas y devueltas por el flujo real; solo WhatsApp es simulado. */
describe('avisos de pedidos cancelados o devueltos (integración)', () => {
  const context = { restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: async () => undefined } }
  const sent: string[] = []
  let sessionId: string
  let cardId: string
  let productId: string
  let clientId: string
  let financial: string
  let stages: string[]
  const table = (name: string) => sandbox.db.connect().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."${name}"` : `"${sandbox.db.tenant}.${name}"`
  const query = async <T>(sql: string): Promise<T[]> => (await sandbox.db.connect().query(sql))[0] as T[]
  const orders = () => require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
  const cancellations = () => require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor)
  const refunds = () => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds
  const repository = () => new (require('../infrastructure/repositories/sequelize-order-notifications.repository').SequelizeOrderNotificationsRepository)(STORE)
  const isRefunded = (ref: string) => require('../infrastructure/sale-state').isFullyRefunded(STORE, ref)
  const channel = { state: async () => ({ state: 'CONNECTED', sessionId: 's' }), send: async (_session: string, _phone: string, message: string) => { sent.push(message)

 return 'OK' } }
  const service = () => new (require('../application/order-notifications.service').OrderNotificationsService)({ repository: repository(), channel, isRefunded, allowManual: () => () => undefined })
  const dispatch = () => require('../application/dispatch-notifications').dispatchDue({
    repository: repository(), channel, isRefunded, allow: () => () => undefined, onChanged: () => undefined, now: () => Date.now() + GRACE_MS + 1000
  })
  const rowsOf = (ref: string) => query<{ status: string, reason: string | null }>(`SELECT "status","reason" FROM ${table('order_notifications')} WHERE "pCodeRef"='${ref}' ORDER BY "createdAtMs"`)
  const move = async (ref: string, from: string, to: string) => {
    expect(await orders().Mutation.moveOrderBoardStatus(null, { input: { pCodeRef: ref, expectedStatusId: from, toStatusId: to } }, context)).toMatchObject({ success: true })
  }
  const sell = async (ref: string, quantity = 1) => {
    const total = PRICE * quantity

    expect(await orders().Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      id: clientId, pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cardId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cardId, amountApplied: total.toFixed(2), authorizationReference: `AUT-${ref}`, idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)).toMatchObject({ success: true })
  }
  const cancel = (ref: string) => cancellations().request({ saleReference: ref, reason: 'Cliente desiste', idempotencyKey: `cancel-${ref}`, disposition: 'RESTOCK' })
  const manual = (ref: string, stageId: string) => service().send({ pCodeRef: ref, stageId, requestId: `request-${ref}-0000001` }, actor.id)

  beforeAll(async () => {
    await sandbox.setup()
    const cash = require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods: Array<{ financialKind: string, payId: string }> = await cash.financialMethodReader.findAll(STORE)

    cardId = methods.find(method => method.financialKind === 'CARD')!.payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1',
      selectedPaymentMethodIds: [methods.find(method => method.financialKind === 'CASH')!.payId, cardId]
    })).id
    productId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Arepa', pCode: 'AR-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 100 } as never)).get('pId'))
    clientId = String((await sandbox.db.models.Client.schema(sandbox.db.tenant).create({
      idStore: STORE, clientName: 'Ana', clientLastName: '', clientNumber: '3001234567', clState: 1, gender: 1, ccClient: 'cc-1', email: 'c@test.local', default: false
    } as never)).get('cliId'))
    const all = await query<{ idStatus: string, state: number }>(`SELECT "idStatus","state" FROM ${table('order_status_types')} ORDER BY "priority"`)

    stages = all.filter(status => ![4, 5].includes(Number(status.state))).map(status => status.idStatus)
    financial = all.find(status => Number(status.state) === 4)!.idStatus
    await repository().setEnabled(true, actor.id, (found: Array<{ statusId: string }>) => found.map(stage => ({ statusId: stage.statusId, enabled: true, template: null })))
  })
  afterAll(() => sandbox.teardown())
  beforeEach(() => { sent.length = 0 })

  it('cancelación con reembolso pendiente: no sale el aviso en cola, ni el de un movimiento posterior, ni uno manual', async () => {
    await sell('CANCEL-1'); await move('CANCEL-1', financial, stages[1])
    expect((await service().preview('CANCEL-1')).blockedCode).toBeNull()
    expect(await cancel('CANCEL-1')).toMatchObject({ operationPhase: 'PENDING_EXTERNAL' })
    // El dinero aún no vuelve: la venta sigue sin contar como devuelta.
    expect(await isRefunded('CANCEL-1')).toBe(false)
    await dispatch()
    expect(await rowsOf('CANCEL-1')).toEqual([{ status: 'OBSOLETE', reason: 'ORDER_CLOSED' }])
    await move('CANCEL-1', stages[1], stages[2]); await dispatch()
    expect((await rowsOf('CANCEL-1')).map(row => row.reason)).toEqual(['ORDER_CLOSED', 'ORDER_CLOSED'])
    expect(await service().preview('CANCEL-1')).toMatchObject({ blockedCode: 'ORDER_CLOSED', blockedMessage: expect.stringContaining('cancelado') })
    await expect(manual('CANCEL-1', stages[2])).rejects.toMatchObject({ code: 'ORDER_CLOSED' })
    expect(sent).toHaveLength(0)
  })

  it('cancelación completada: tampoco avisa', async () => {
    await sell('CANCEL-2'); await move('CANCEL-2', financial, stages[1])
    const pending = await cancel('CANCEL-2')

    await sandbox.db.connect().query(`UPDATE ${table('sale_cancellation_operations')} SET "phase"='OPERATOR_CONFIRMED' WHERE "id"='${pending.operationId}'`)
    await dispatch()
    expect(sent).toHaveLength(0)
  })

  it('cancelación retirada: el pedido vuelve a poder avisar', async () => {
    await sell('CANCEL-3'); await move('CANCEL-3', financial, stages[1])
    const pending = await cancel('CANCEL-3')

    await cancellations().withdraw({ refundId: pending.latestCancellationRefund.id, reason: 'El cliente lo quiere', idempotencyKey: 'withdraw-3' })
    expect((await service().preview('CANCEL-3')).blockedCode).toBeNull()
    await dispatch()
    expect(sent).toHaveLength(1)
  })

  it('una devolución parcial no frena los avisos', async () => {
    await sell('PARTIAL-1', 3); await move('PARTIAL-1', financial, stages[1])
    const [line] = (await refunds().preview('PARTIAL-1')).lines

    await refunds().request({ saleReference: 'PARTIAL-1', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Sobró', idempotencyKey: 'partial-1' })
    await dispatch()
    expect(sent).toHaveLength(1)
    expect((await service().preview('PARTIAL-1')).blockedCode).toBeNull()
    await move('PARTIAL-1', stages[1], stages[2])
    await manual('PARTIAL-1', stages[2]); await dispatch()
    expect(sent).toHaveLength(2)
  })
})
