/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Revisión manual (NEEDS_REVIEW): no mueve dinero ni inventario. Un supervisor puede cerrarla con motivo y la venta
 * vuelve a poder cancelarse; si mientras tanto hubo una devolución, no se cierra como «sin efectos».
 */
const STORE = 'store-cancel-review-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const other = { id: 'supervisor-2', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000

type Actor = typeof cashier
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: (actor: Actor = cashier) => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  cancellations: (actor: Actor = cashier) => require('../main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  recovery: (actor: Actor) => require('../main/factories/sale-cancellations.factory').SaleCancellationRecoveryFactory(actor)
})
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } }

describe('Cancelaciones — revisión manual (SQLite real)', () => {
  let sessionId: string
  let cashId: string
  let cardId: string
  let productId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashId = methods.find((m: { financialKind: string }) => m.financialKind === 'CASH').payId
    cardId = methods.find((m: { financialKind: string }) => m.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY',
      reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashId, cardId]
    })).id
    productId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Arepa', pCode: 'AR-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 100
    })).get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const rows = async <T>(sql: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { type: 'SELECT', replacements }) as T[]
  const state = async () => ({
    stock: Number((await rows<{ stock: number }>('SELECT "stock" FROM {product_models} WHERE "pId"=:productId', { productId }))[0].stock),
    balance: String((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor),
    entries: Number((await rows<{ n: number }>('SELECT COUNT(*) AS "n" FROM {journal_entries}'))[0].n),
    refunds: Number((await rows<{ n: number }>('SELECT COUNT(*) AS "n" FROM {sale_refunds}'))[0].n)
  })
  const operation = async (id: string) => (await rows<{ phase: string, fiscalStatus: string }>('SELECT "phase","fiscalStatus" FROM {sale_cancellation_operations} WHERE "id"=:id', { id }))[0]
  const sell = async (ref: string, methodId: string) => {
    const total = PRICE.toFixed(2)

    expect(await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId, amountApplied: total, ...(methodId === cashId ? { cashTendered: total, expectedChange: '0.00' } : { authorizationReference: `AUT-${ref}` }), idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)).toMatchObject({ success: true })
  }
  const review = (ref: string, key = `review-${ref}`) =>
    lazy().cancellations().requestManualReview({ saleReference: ref, reason: 'Cobro dudoso', details: 'El cliente dice que pagó dos veces', idempotencyKey: key })
  const cancel = (ref: string, key: string) =>
    lazy().cancellations().request({ saleReference: ref, reason: 'Pedido equivocado', idempotencyKey: key, disposition: 'RESTOCK', cashSessionId: sessionId })

  it('pedirla no mueve nada y bloquea la venta; repetirla devuelve la misma; sin detalle se rechaza', async () => {
    await sell('REV-1', cashId)
    const before = await state()

    await expect(lazy().cancellations().requestManualReview({ saleReference: 'REV-1', reason: 'x', details: '  ', idempotencyKey: 'review-empty' })).rejects.toMatchObject({ name: 'CancellationError' })
    const first = await review('REV-1')

    expect(first).toMatchObject({ operationPhase: 'NEEDS_REVIEW', cancellationStatus: 'RECONCILIATION_REQUIRED', canRequest: false })
    expect((await review('REV-1')).operationId).toBe(first.operationId)
    await expect(cancel('REV-1', 'cancel-blocked')).rejects.toMatchObject({ code: expect.stringMatching(/^CANCELLATION_/) })
    expect(await state()).toEqual(before)
  })

  it('un supervisor la cierra con motivo: queda WITHDRAWN sin nota crédito, sin mover nada, y la venta se puede cancelar de verdad', async () => {
    const operationId = (await lazy().cancellations().get('REV-1')).operationId as string
    const before = await state()

    await expect(lazy().recovery(supervisor).resolve({ operationId, reason: ' ' })).rejects.toMatchObject({ name: 'CancellationError' })
    expect((await operation(operationId)).phase).toBe('NEEDS_REVIEW')

    const closed = await lazy().recovery(supervisor).resolve({ operationId, reason: 'El extracto muestra un solo cobro' })

    expect(closed.outcome).toBe('DISCARDED')
    expect(await operation(operationId)).toEqual({ phase: 'WITHDRAWN', fiscalStatus: 'NOT_REQUIRED' })
    expect(await rows('SELECT "phase","actorId","reason" FROM {sale_cancellation_events} WHERE "operationId"=:operationId ORDER BY "occurredAt"', { operationId })).toEqual([
      { phase: 'NEEDS_REVIEW', actorId: cashier.id, reason: 'Cobro dudoso | El cliente dice que pagó dos veces' },
      { phase: 'WITHDRAWN', actorId: supervisor.id, reason: 'Revisión cerrada por supervisor: El extracto muestra un solo cobro' }
    ])
    expect(await state()).toEqual(before)
    expect((await lazy().cancellations().followUps()).some((f: { operationId: string }) => f.operationId === operationId)).toBe(false)

    expect((await cancel('REV-1', 'cancel-after-review')).operationPhase).toBe('RECORDED_CASH')
    expect(await state()).toMatchObject({ stock: before.stock + 1, balance: String(BigInt(before.balance) - 1000000n), refunds: before.refunds + 1 })
  })

  it('pedir dos revisiones de la misma venta con claves distintas, seguidas o a la vez, deja una sola activa', async () => {
    await sell('REV-5', cashId)
    const results = await Promise.allSettled(['a', 'b'].map(suffix => review('REV-5', `review-REV-5-${suffix}`)))

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    await expect(review('REV-5', 'review-REV-5-c')).rejects.toMatchObject({ code: expect.stringMatching(/^CANCELLATION_/) })
    expect(await rows('SELECT "id" FROM {sale_cancellation_operations} WHERE "saleReference"=\'REV-5\'')).toHaveLength(1)
  })

  it('dos supervisores a la vez: una sola cierra y queda un único evento de cierre', async () => {
    await sell('REV-2', cashId)
    const { operationId } = await review('REV-2')
    const results = await Promise.allSettled([supervisor, other].map(actor => lazy().recovery(actor).resolve({ operationId, reason: 'Sin novedad' })))

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason).toMatchObject({ code: 'CANCELLATION_NOT_RECOVERABLE' })
    expect(await rows('SELECT "id" FROM {sale_cancellation_events} WHERE "operationId"=:operationId AND "phase"=\'WITHDRAWN\'', { operationId })).toHaveLength(1)
  })

  it('con una devolución pedida o hecha después de abrirla no se cierra: sigue en revisión y nada cambia', async () => {
    await sell('REV-3', cardId)
    const { operationId } = await review('REV-3')
    const pending = await lazy().refunds().request({ saleReference: 'REV-3', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Aparte', idempotencyKey: 'rev3-refund' })

    expect(pending.status).toBe('PENDING_EXTERNAL')
    await expect(lazy().recovery(supervisor).resolve({ operationId, reason: 'Cerrar' })).rejects.toMatchObject({ code: 'CANCELLATION_REVIEW_HAS_EFFECTS' })
    await lazy().refunds(supervisor).confirmExternal({ refundId: pending.id, externalReference: 'B-1', externallyVerified: true, idempotencyKey: 'rev3-confirm' })
    const before = await state()

    await expect(lazy().recovery(supervisor).resolve({ operationId, reason: 'Cerrar' })).rejects.toMatchObject({ code: 'CANCELLATION_REVIEW_HAS_EFFECTS' })
    expect((await operation(operationId)).phase).toBe('NEEDS_REVIEW')
    expect(await state()).toEqual(before)
  })

  it('si la devolución se retiró sin mover dinero, la revisión sí se puede cerrar', async () => {
    await sell('REV-4', cardId)
    const { operationId } = await review('REV-4')
    const pending = await lazy().refunds().request({ saleReference: 'REV-4', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Aparte', idempotencyKey: 'rev4-refund' })

    await lazy().refunds(supervisor).cancel({ refundId: pending.id, reason: 'El banco la rechazó', idempotencyKey: 'rev4-cancel' })
    // Repetir con la misma clave devuelve la misma devolución sin escribir; otra clave u otro motivo es un conflicto.
    const stored = async () => await rows('SELECT "status","cancelledAt","cancelReason","cancelKey" FROM {sale_refunds} WHERE "id"=:id', { id: pending.id })
    const once = await stored()
    const again = (reason: string, idempotencyKey: string) => lazy().refunds(supervisor).cancel({ refundId: pending.id, reason, idempotencyKey })

    expect(await again('El banco la rechazó', 'rev4-cancel')).toMatchObject({ id: pending.id, status: 'CANCELLED' })
    for (const other of [['El banco la rechazó', 'rev4-otra'], ['Otro motivo', 'rev4-cancel']]) {
      await expect(again(other[0], other[1])).rejects.toMatchObject({ code: 'REFUND_IDEMPOTENCY_CONFLICT' })
    }
    expect(await stored()).toEqual(once)
    expect((await lazy().recovery(supervisor).resolve({ operationId, reason: 'Cerrar' })).operation.phase).toBe('WITHDRAWN')
  })

  it('retirar una cancelación pendiente: repetirlo no cambia nada y la venta se puede cancelar de nuevo', async () => {
    await sell('WD-1', cardId)
    const cancelCard = (idempotencyKey: string) => lazy().cancellations().request({ saleReference: 'WD-1', reason: 'Pedido equivocado', idempotencyKey, disposition: 'RESTOCK' })
    const pending = await cancelCard('wd1-req')
    const refundId = pending.latestCancellationRefund.id as string
    const before = await state()
    const withdraw = (idempotencyKey: string, reason = 'El banco la rechazó') => lazy().cancellations(supervisor).withdraw({ refundId, reason, idempotencyKey })

    expect(await withdraw('wd1-no')).toMatchObject({ operationPhase: 'WITHDRAWN', canRequest: true })
    const events = async () => await rows('SELECT "phase" FROM {sale_cancellation_events} WHERE "operationId"=:id ORDER BY "occurredAt"', { id: pending.operationId })
    const done = await events()

    expect(await withdraw('wd1-no')).toMatchObject({ operationPhase: 'WITHDRAWN' })
    expect(await events()).toEqual(done)
    // Misma clave con otro motivo: conflicto, no un éxito silencioso.
    await expect(lazy().refunds(supervisor).cancel({ refundId, reason: 'Otro motivo', idempotencyKey: 'wd1-no' })).rejects.toMatchObject({ code: expect.stringMatching(/^REFUND_/) })
    expect(await state()).toEqual(before)

    const second = await cancelCard('wd1-again')

    expect(second).toMatchObject({ operationPhase: 'PENDING_EXTERNAL' })
    expect(second.operationId).not.toBe(pending.operationId)
    await lazy().cancellations(supervisor).confirmExternal({ refundId: second.latestCancellationRefund.id, externalReference: 'B-WD', externallyVerified: true, idempotencyKey: 'wd1-ok' })
    expect(await state()).toMatchObject({ stock: before.stock + 1 })
    expect(await rows('SELECT "status","amountMinor" FROM {sale_refunds} WHERE "saleReference"=\'WD-1\' AND "status"=\'COMPLETED\'')).toHaveLength(1)
  })

  describe('pedido sin cobro', () => {
    const seed = async (ref: string, lines: Array<{ productId: string, unitPrice: number, quantity: number }> = []) => {
      const types = await rows<{ idStatus: string, state: number }>('SELECT "idStatus","state" FROM {order_status_types}')
      const { seedSale } = require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')

      return await seedSale(STORE, { idStatus: types.find(t => Number(t.state) === 1)!.idStatus, cartRef: `C-${ref}`, pCodeRef: ref, totalProductsPrice: lines.length ? PRICE : 0, lines })
    }
    const statusOf = async (ref: string) => (await rows<{ name: string }>('SELECT t."name" FROM {sale_index} i JOIN {order_status_types} t ON t."idStatus"=i."idStatus" WHERE i."pCodeRef"=:ref', { ref }))[0].name
    const reject = (ref: string, key: string, actor: Actor = cashier) => lazy().cancellations(actor).cancelUnpaidOrder({ saleReference: ref, reason: 'No llegó', idempotencyKey: key })

    it('cobrarlo y rechazarlo a la vez, en cualquier orden: nunca queda rechazado con dinero recibido', async () => {
      for (const ref of ['UP-1', 'UP-2']) {
        await seed(ref)
        const before = await state()
        const charge = () => lazy().orders.Mutation.registerSalesStore(null, {
          input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
          pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
          paymentInput: { methodId: cashId, amountApplied: PRICE.toFixed(2), cashTendered: PRICE.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
        }, context) as Promise<{ success: boolean }>

        await Promise.allSettled((ref === 'UP-1' ? [charge, () => reject(ref, `${ref}-no`)] : [() => reject(ref, `${ref}-no`), charge]).map(run => run()))
        const paid = await rows('SELECT "id" FROM {sale_payments} WHERE "saleReference"=:ref', { ref })

        expect([await statusOf(ref), paid.length]).toEqual(['RECHAZADA', 0])
        // La referencia ya era de ese pedido: el cobro no descontó inventario ni movió la caja.
        expect(await state()).toEqual(before)
      }
    })

    it('dos personas lo rechazan a la vez: una operación; con pagos registrados no se rechaza', async () => {
      await seed('UP-3')
      const results = await Promise.allSettled([reject('UP-3', 'up3-a'), reject('UP-3', 'up3-b', supervisor)])

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      expect(await rows('SELECT "id" FROM {sale_cancellation_operations} WHERE "saleReference"=\'UP-3\'')).toHaveLength(1)
      await sell('UP-4', cashId)
      const before = [await statusOf('UP-4'), await state()]

      await expect(reject('UP-4', 'up4')).rejects.toMatchObject({ code: expect.stringMatching(/^CANCELLATION_UNPAID_/) })
      expect([await statusOf('UP-4'), await state()]).toEqual(before)
    })

    it('con productos no se rechaza (no se sabe si descontó inventario): lo explica, no cambia nada y admite revisión manual', async () => {
      await seed('UP-5', [{ productId, unitPrice: PRICE, quantity: 1 }])
      const before = [await statusOf('UP-5'), await state()]

      await expect(reject('UP-5', 'up5')).rejects.toMatchObject({ code: 'CANCELLATION_UNPAID_INVENTORY_UNVERIFIED', message: expect.stringContaining('Pide una revisión manual') })
      expect([await statusOf('UP-5'), await state()]).toEqual(before)
      expect(await review('UP-5')).toMatchObject({ operationPhase: 'NEEDS_REVIEW' })
    })
  })

  it('confirmar y retirar una devolución externa a la vez: gana una y el dinero coincide con la ganadora', async () => {
    for (const ref of ['EXT-1', 'EXT-2']) {
      await sell(ref, cardId)
      const pending = await lazy().refunds().request({ saleReference: ref, scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Tarjeta', idempotencyKey: `${ref}-req` })
      const before = await state()
      const confirm = () => lazy().refunds(supervisor).confirmExternal({ refundId: pending.id, externalReference: 'B-2', externallyVerified: true, idempotencyKey: `${ref}-ok` })
      const withdraw = () => lazy().refunds(other).cancel({ refundId: pending.id, reason: 'Rechazada', idempotencyKey: `${ref}-no` })
      const results = await Promise.allSettled((ref === 'EXT-1' ? [confirm, withdraw] : [withdraw, confirm]).map(run => run()))

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      const [stored] = await rows<{ status: string, paymentId: string | null }>('SELECT "status","paymentId" FROM {sale_refunds} WHERE "id"=:id', { id: pending.id })
      const paid = await rows<{ settlementAmountMinor: string }>('SELECT "settlementAmountMinor" FROM {sale_payments} WHERE "direction"=\'REFUND\' AND "id"=:id', { id: stored.paymentId ?? '' })
      const completed = stored.status === 'COMPLETED'

      expect(['COMPLETED', 'CANCELLED']).toContain(stored.status)
      expect(paid.map(p => String(p.settlementAmountMinor))).toEqual(completed ? ['1000000'] : [])
      expect((await state()).stock).toBe(before.stock + (completed ? 1 : 0))
      expect((await state()).entries > before.entries).toBe(completed)
    }
  })

  it('dos supervisores confirman la misma devolución con claves distintas: un solo pago, un solo reintegro', async () => {
    await sell('EXT-3', cardId)
    const pending = await lazy().refunds().request({ saleReference: 'EXT-3', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'Tarjeta', idempotencyKey: 'ext3-req' })
    const before = await state()
    const payments = async () => Number((await rows<{ n: number }>('SELECT COUNT(*) AS "n" FROM {sale_payments} WHERE "direction"=\'REFUND\''))[0].n)
    const paidBefore = await payments()
    const results = await Promise.allSettled([supervisor, other].map((actor, i) =>
      lazy().refunds(actor).confirmExternal({ refundId: pending.id, externalReference: `B-${i}`, externallyVerified: true, idempotencyKey: `ext3-ok-${i}` })))

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await payments()).toBe(paidBefore + 1)
    expect((await state()).stock).toBe(before.stock + 1)
  })
})
