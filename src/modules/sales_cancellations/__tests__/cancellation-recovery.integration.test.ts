/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * C-01: cancelaciones pagadas que quedan entre "operación preparada" y
 * "reembolso enlazado" (el proceso cae entre ambos pasos). El barrido nunca
 * mueve dinero: enlaza el reembolso si existe o marca RECOVERY_REQUIRED, y un
 * supervisor distinto del cajero puede descartarla para liberar la venta.
 */
const STORE = 'store-cancel-recovery-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const MINUTE = 60_000
const lazy = () => {
  const factories = require('../main/factories/sale-cancellations.factory')
  const { SequelizeCancellationOperationRepository } = require('../infrastructure/repositories/sequelize-cancellation-operation.repository')
  const { requestFingerprint } = require('../domain/cancellation-operation')

  return {
    cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
    refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
    orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
    cancellations: factories.SaleCancellationsFactory(cashier),
    recovery: (actor: { id: string; storeId: string }) => factories.SaleCancellationRecoveryFactory(actor),
    operations: new SequelizeCancellationOperationRepository(STORE),
    requestFingerprint
  }
}
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Recuperación de cancelaciones atascadas — integración SQLite', () => {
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
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })).id
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Pizza', pCode: 'PIZ-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 20
    })

    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const stock = async () => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(productId)).get('stock'))
  const balance = async () => (await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor
  const sell = async (ref: string, quantity: number) => {
    const total = (PRICE * quantity).toFixed(2)
    const result = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)

    expect(result).toMatchObject({ success: true })

    return result.data.stPId as string
  }
  /** Simulates the crash: the operation is persisted PREPARED, then the process dies. */
  const prepare = async (ref: string, key: string) => {
    const { operations, requestFingerprint } = lazy()
    const input = { saleReference: ref, reason: 'Pedido equivocado', idempotencyKey: key, disposition: 'RESTOCK', cashSessionId: sessionId }
    const saleId = (await (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')).saleIndexRows(STORE, '"pCodeRef" = :ref', { ref }))[0].saleId

    return {
      input,
      op: await operations.acquire({ saleId, saleReference: ref, kind: 'PAID_REFUND', idempotencyKey: key,
        requestHash: requestFingerprint(input, cashier.id), reason: input.reason, requestedBy: cashier.id })
    }
  }
  const later = (minutes: number) => new Date(Date.now() + minutes * MINUTE)

  it('mientras la venta está atascada no se puede volver a cancelar', async () => {
    await sell('SALE-A', 2)
    const { op } = await prepare('SALE-A', 'cancel-a')

    expect(op.phase).toBe('PREPARED')
    const view = await lazy().cancellations.get('SALE-A')

    expect(view.canRequest).toBe(false)
    expect(view.issues).toContain('CANCELLATION_OPERATION_PREPARED')
  })

  it('el barrido respeta el tiempo límite: una operación reciente no se toca', async () => {
    const result = await lazy().recovery({ id: 'system:cancellation-recovery', storeId: STORE }).sweep(new Date())

    expect(result).toEqual({ inspected: 0, linked: 0, flagged: 0, failed: 0 })
  })

  it('sin reembolso, el barrido la marca RECOVERY_REQUIRED y no mueve dinero ni stock', async () => {
    const before = { stock: await stock(), balance: await balance() }
    const result = await lazy().recovery({ id: 'system:cancellation-recovery', storeId: STORE }).sweep(later(20))

    expect(result).toMatchObject({ inspected: 1, flagged: 1, linked: 0, failed: 0 })
    const view = await lazy().cancellations.get('SALE-A')

    expect(view.operationPhase).toBe('RECOVERY_REQUIRED')
    expect(view.canRequest).toBe(false)
    expect({ stock: await stock(), balance: await balance() }).toEqual(before)
  })

  it('un supervisor la descarta, la venta queda libre y la clave vieja ya no paga', async () => {
    const { operations } = lazy()
    const op = await operations.byKey('cancel-a')
    const before = { stock: await stock(), balance: await balance() }
    const resolved = await lazy().recovery(supervisor).resolve({ operationId: op.id, reason: 'El cajero cerró la app' })

    expect(resolved.outcome).toBe('DISCARDED')
    expect(resolved.operation.phase).toBe('WITHDRAWN')
    expect({ stock: await stock(), balance: await balance() }).toEqual(before)
    expect((await lazy().cancellations.get('SALE-A')).canRequest).toBe(true)

    // The original cashier retrying the same key must not trigger the refund now.
    await expect(lazy().cancellations.request({
      saleReference: 'SALE-A', reason: 'Pedido equivocado', idempotencyKey: 'cancel-a', disposition: 'RESTOCK', cashSessionId: sessionId
    })).rejects.toMatchObject({ code: 'CANCELLATION_OPERATION_DISCARDED' })
    expect({ stock: await stock(), balance: await balance() }).toEqual(before)

    // A new cancellation with a new key works normally.
    const view = await lazy().cancellations.request({
      saleReference: 'SALE-A', reason: 'Pedido equivocado', idempotencyKey: 'cancel-a-2', disposition: 'RESTOCK', cashSessionId: sessionId
    })

    expect(view.operationPhase).toBe('RECORDED_CASH')
    expect(await stock()).toBe(before.stock + 2)
    expect(BigInt(await balance())).toBe(BigInt(before.balance) - BigInt(PRICE * 2 * 100))
  })

  it('con el reembolso ya pagado pero sin enlazar, el barrido lo enlaza sin pagar dos veces', async () => {
    await sell('SALE-B', 3)
    const { op } = await prepare('SALE-B', 'cancel-b')

    // Crash AFTER the refund engine committed but BEFORE attachRefund.
    await lazy().refunds.request({ saleReference: 'SALE-B', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      reason: 'Cancelación total: Pedido equivocado', idempotencyKey: op.refundKey, cashSessionId: sessionId })
    const afterRefund = { stock: await stock(), balance: await balance() }
    const result = await lazy().recovery({ id: 'system:cancellation-recovery', storeId: STORE }).sweep(later(20))

    expect(result).toMatchObject({ inspected: 1, linked: 1, flagged: 0, failed: 0 })
    const view = await lazy().cancellations.get('SALE-B')

    expect(view.operationPhase).toBe('RECORDED_CASH')
    expect(view.issues).not.toContain('CANCELLATION_REFUND_LINK_PENDING')
    expect({ stock: await stock(), balance: await balance() }).toEqual(afterRefund)
  })

  it('un supervisor no puede descartar una operación con reembolso: la enlaza', async () => {
    await sell('SALE-C', 1)
    const { op } = await prepare('SALE-C', 'cancel-c')

    await lazy().refunds.request({ saleReference: 'SALE-C', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      reason: 'Cancelación total: Pedido equivocado', idempotencyKey: op.refundKey, cashSessionId: sessionId })
    const afterRefund = { stock: await stock(), balance: await balance() }
    const resolved = await lazy().recovery(supervisor).resolve({ operationId: op.id, reason: 'Revisión de cierre' })

    expect(resolved.outcome).toBe('LINKED')
    expect(resolved.operation.phase).toBe('RECORDED_CASH')
    expect({ stock: await stock(), balance: await balance() }).toEqual(afterRefund)
  })

  it('rechaza resolver operaciones que no están atascadas', async () => {
    const { operations } = lazy()
    const done = await operations.byKey('cancel-c')

    await expect(lazy().recovery(supervisor).resolve({ operationId: done.id, reason: 'x' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_NOT_RECOVERABLE' })
    await expect(lazy().recovery(supervisor).resolve({ operationId: 'no-existe', reason: 'x' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_NOT_FOUND' })
  })

  it('el historial deja constancia de quién recuperó cada operación', async () => {
    const { operations } = lazy()
    const op = await operations.byKey('cancel-a')
    const events = await sandbox.db.connect().query(
      `SELECT "phase","actorId" FROM "${sandbox.db.tenant}.sale_cancellation_events" WHERE "operationId"=:op ORDER BY "occurredAt"`,
      { replacements: { op: op.id }, type: 'SELECT' })

    expect(events).toEqual([
      { phase: 'PREPARED', actorId: cashier.id },
      { phase: 'RECOVERY_REQUIRED', actorId: 'system:cancellation-recovery' },
      { phase: 'WITHDRAWN', actorId: supervisor.id }
    ])
  })
})
