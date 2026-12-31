/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * FV-01 (formal/models/sales/cancellation.tla.ts, invariante `noRefundOnDiscardedOperation`):
 * requestCheck → resolve (supervisor descarta) → requestRefund. La solicitud ya leyó la operación como PREPARED
 * cuando el supervisor la descarta; si el motor de reembolsos paga igual, queda dinero devuelto sobre una operación
 * WITHDRAWN sin reembolso enlazado (sin obligación de nota crédito y sin recuperación posible).
 */
const STORE = 'store-cancel-discard-race-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const lazy = () => {
  const factories = require('../main/factories/sale-cancellations.factory')
  const { SequelizeCancellationOperationRepository } = require('../infrastructure/repositories/sequelize-cancellation-operation.repository')
  const { requestFingerprint } = require('../domain/cancellation-operation')

  return {
    cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
    orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
    gateway: require('../infrastructure/repositories/refunds-cancellation.gateway').RefundsCancellationGateway,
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

describe('FV-01: descarte del supervisor durante una solicitud de cancelación en curso — integración SQLite', () => {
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
  const refundsOf = async (reference: string) => (await require('../../sales_refunds/main/factories/sale-refunds.factory')
    .SaleRefundServicesTenantFactory(cashier).refunds.list(reference) as Array<{ id: string; status: string }>).map(refund => refund.status)

  it('el reembolso no se paga si la operación fue descartada entre la lectura y el pago', async () => {
    const ref = 'SALE-RACE'
    const total = (PRICE * 2).toFixed(2)
    const sale = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 2, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * 2,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)

    expect(sale).toMatchObject({ success: true })

    // La operación quedó PREPARED (el proceso original cayó); el cajero reintenta con la misma clave.
    const { operations, requestFingerprint, gateway } = lazy()
    const input = { saleReference: ref, reason: 'Pedido equivocado', idempotencyKey: 'cancel-race', disposition: 'RESTOCK', cashSessionId: sessionId }
    const saleId = (await (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')).saleIndexRows(STORE, '"pCodeRef" = :ref', { ref }))[0].saleId
    const op = await operations.acquire({ saleId, saleReference: ref, kind: 'PAID_REFUND', idempotencyKey: 'cancel-race',
      requestHash: requestFingerprint(input, cashier.id), reason: input.reason, requestedBy: cashier.id })
    const before = { stock: await stock(), balance: await balance() }
    // Intercalación exacta del contraejemplo: tras leer la operación (aún PREPARED) y antes de pedir el reembolso,
    // el supervisor la descarta.
    const original = gateway.prototype.findByKey
    let discarded: unknown = null
    let fired = false
    const spy = jest.spyOn(gateway.prototype, 'findByKey').mockImplementation(async function (this: unknown, key: unknown) {
      const found = await original.call(this, key)

      // El propio descarte consulta el reembolso por la misma pasarela: solo se intercala una vez.
      if (!fired) {
        fired = true
        discarded = await lazy().recovery(supervisor).resolve({ operationId: op.id, reason: 'El cajero cerró la app' })
      }

      return found
    })
    let outcome: unknown

    try { outcome = await lazy().cancellations.request(input) } catch (error) { outcome = error } finally { spy.mockRestore() }

    expect(discarded).toMatchObject({ outcome: 'DISCARDED' })
    const after = await operations.byId(op.id)

    expect(after.phase).toBe('WITHDRAWN')
    // Invariante: una operación descartada nunca convive con un reembolso que movió dinero.
    expect(await refundsOf(ref)).toEqual([])
    expect({ stock: await stock(), balance: await balance() }).toEqual(before)
    expect(outcome).toMatchObject({ code: 'CANCELLATION_OPERATION_DISCARDED' })

    // La venta queda libre: una cancelación nueva (otra clave) paga una sola vez.
    const view = await lazy().cancellations.request({ ...input, idempotencyKey: 'cancel-race-2' })

    expect(view.operationPhase).toBe('RECORDED_CASH')
    expect(await refundsOf(ref)).toHaveLength(1)
    expect(await stock()).toBe(before.stock + 2)
  })
})
