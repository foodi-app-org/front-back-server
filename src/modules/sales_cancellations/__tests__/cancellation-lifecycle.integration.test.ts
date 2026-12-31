/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Ciclo completo de una cancelación pagada sobre un tenant real (SQLite; `TEST_DB=postgres` para Postgres):
 * - tarjeta: pendiente → confirmación del operador → conciliación con el proveedor → nota crédito;
 * - retiro de una cancelación pendiente;
 * - máquina de estados (compare-and-set) y garantías de la base (UNIQUE parcial, triggers/CHECK);
 * - obligación fiscal en la outbox, que el relay de inventario no consume.
 */
const STORE = 'store-cancel-lifecycle-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const auditor = { id: 'auditor-1', storeId: STORE }
/** SUPERADMIN (dueño): exento de las reglas de segunda persona. */
const owner = { id: 'owner-1', storeId: STORE, rbac: { isOwner: true, permissions: {} } }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const lazy = () => {
  const factories = require('../main/factories/sale-cancellations.factory')
  const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
  const { SequelizeCancellationOperationRepository } = require('../infrastructure/repositories/sequelize-cancellation-operation.repository')

  return {
    cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
    orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
    cancellations: (actor = cashier) => factories.SaleCancellationsFactory(actor),
    operations: new SequelizeCancellationOperationRepository(STORE),
    repo: new SequelizeCashRepository(STORE),
    accounting: require('../../accounting/application/accounting-queries'),
    relay: require('../../stock/infrastructure/outbox/inventory-outbox.relay')
  }
}
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Ciclo de vida de cancelaciones — integración', () => {
  let sessionId: string
  let cashId: string
  let cardId: string
  let productId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (fn: (tx: any) => Promise<any>): Promise<any> => lazy().repo.read(fn)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const write = (fn: (tx: any) => Promise<any>): Promise<any> => lazy().repo.transaction(fn)
  const sell = async (ref: string, methodId: string) => {
    const total = PRICE.toFixed(2)
    const cash = methodId === cashId
    const result = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: methodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId, amountApplied: total, ...(cash ? { cashTendered: total, expectedChange: '0.00' } : { authorizationReference: `AUT-${ref}` }), idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)

    expect(result).toMatchObject({ success: true })
  }
  const cancel = (ref: string, cash: boolean) => lazy().cancellations().request({
    saleReference: ref, reason: 'Cliente desiste', idempotencyKey: `cancel-${ref}`, disposition: 'RESTOCK',
    ...(cash ? { cashSessionId: sessionId } : {})
  })
  const outbox = async (operationId: string) => (await read(tx => tx.query(
    `SELECT "type","payload","publishedAt" FROM ${tx.table('outbox_events')} WHERE "type"='SALE_CANCELLATION_CREDIT_NOTE_REQUIRED'`)))
    .filter((row: { payload: string }) => JSON.parse(row.payload).operationId === operationId)
  const books = async () => {
    const balance = await read(tx => lazy().accounting.trialBalance(tx, STORE))

    expect(balance.balanced).toBe(true)
    expect(balance.totalDebit).toBe(balance.totalCredit)
  }
  const returns = () => read(tx => lazy().accounting.conceptBalanceMinor(tx, STORE, 'SALES_RETURNS'))
  const yesterday = () => new Date(Date.now() - 86_400_000).toISOString()

  it('superadmin (dueño): solicita, confirma el abono y concilia su propia cancelación; un supervisor no', async () => {
    await sell('CARD-OWNER', cardId)
    const pending = await lazy().cancellations(owner).request({ saleReference: 'CARD-OWNER', reason: 'Cliente desiste', idempotencyKey: 'cancel-CARD-OWNER', disposition: 'RESTOCK' })
    const refundId = pending.latestCancellationRefund.id

    expect(await lazy().cancellations(owner).confirmExternal({ refundId, externalReference: null, externallyVerified: true, idempotencyKey: 'card-owner-ok' }))
      .toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED' })
    const evidence = { operationId: pending.operationId, providerReference: 'EXTRACTO-OWNER', settledAmountMinor: '1000000', settledAt: yesterday() }

    expect(await lazy().cancellations(owner).verifyProviderSettlement(evidence)).toMatchObject({ operationPhase: 'PROVIDER_VERIFIED', providerVerified: true })

    // Sin rol de dueño la regla sigue: quien solicitó no confirma.
    await sell('CARD-SUP', cardId)
    const other = await lazy().cancellations(supervisor).request({ saleReference: 'CARD-SUP', reason: 'Cliente desiste', idempotencyKey: 'cancel-CARD-SUP', disposition: 'RESTOCK' })

    await expect(lazy().cancellations(supervisor).confirmExternal({ refundId: other.latestCancellationRefund.id, externalReference: null, externallyVerified: true, idempotencyKey: 'card-sup-ok' }))
      .rejects.toMatchObject({ code: expect.stringMatching(/SECOND_APPROVER/) })
  })

  it('tarjeta sin comprobante: el operador confirma sin referencia (null), el reintento es idempotente y el extracto sigue obligatorio', async () => {
    const refundRef = async (refundId: string) => (await read(tx => tx.query(
      `SELECT "externalReference","status" FROM ${tx.table('sale_refunds')} WHERE "id"=:refundId`, { refundId })))[0]
    const confirmWithout = async (ref: string, key: string) => {
      await sell(ref, cardId)
      const pending = await cancel(ref, false)
      const refundId = pending.latestCancellationRefund.id
      const input = { refundId, externalReference: '   ', externallyVerified: true, idempotencyKey: key }
      const confirmed = await lazy().cancellations(supervisor).confirmExternal(input)

      expect(confirmed).toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED', cancellationStatus: 'RECONCILIATION_REQUIRED' })
      expect(await refundRef(refundId)).toMatchObject({ externalReference: null, status: 'COMPLETED' })
      // Mismo idempotencyKey y referencia nula: devuelve la misma confirmación, sin otro desembolso.
      const returnsAfter = await returns()

      expect(await lazy().cancellations(supervisor).confirmExternal({ ...input, externalReference: null }))
        .toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED' })
      expect(await returns()).toBe(returnsAfter)

      return pending.operationId
    }
    const operationId = await confirmWithout('CARD-NOREF-1', 'card-noref-1-ok')

    // Varios reembolsos sin comprobante conviven (UNIQUE admite varios NULL).
    await confirmWithout('CARD-NOREF-2', 'card-noref-2-ok')
    await books()
    // La referencia del extracto (conciliación final) sigue siendo obligatoria.
    await expect(lazy().cancellations(auditor).verifyProviderSettlement({ operationId, providerReference: '  ', settledAmountMinor: '1000000', settledAt: yesterday() }))
      .rejects.toMatchObject({ code: 'CANCELLATION_INVALID_INPUT' })
  })

  it('tarjeta: pendiente → operador → proveedor (otra persona, importe exacto) → nota crédito', async () => {
    await sell('CARD-1', cardId)
    const returnsBefore = await returns()
    const pending = await cancel('CARD-1', false)

    expect(pending).toMatchObject({ operationPhase: 'PENDING_EXTERNAL', cancellationStatus: 'PENDING_EXTERNAL', fiscalStatus: 'NOT_EVALUATED' })
    const refundId = pending.latestCancellationRefund.id
    const operationId = pending.operationId

    expect(await returns()).toBe(returnsBefore)

    const confirmed = await lazy().cancellations(supervisor).confirmExternal({
      refundId, externalReference: 'BANK-1', externallyVerified: true, idempotencyKey: 'card-1-ok'
    })

    expect(confirmed).toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED', cancellationStatus: 'RECONCILIATION_REQUIRED', providerVerified: false })
    expect(confirmed.issues).toContain('PROVIDER_SETTLEMENT_UNVERIFIED')
    expect(await returns()).toBe(returnsBefore + 1000000n)
    await books()
    expect(await outbox(operationId)).toHaveLength(0)
    expect((await lazy().cancellations(auditor).followUps()).find((f: { operationId: string }) => f.operationId === operationId))
      .toMatchObject({ nextAction: 'VERIFY_PROVIDER' })

    const evidence = { operationId, providerReference: 'EXTRACTO-0912', settledAmountMinor: '1000000', settledAt: yesterday() }

    // Quien confirmó no concilia su propia confirmación.
    await expect(lazy().cancellations(supervisor).verifyProviderSettlement(evidence)).rejects.toMatchObject({ code: 'CANCELLATION_PROVIDER_SAME_ACTOR' })
    await expect(lazy().cancellations(auditor).verifyProviderSettlement({ ...evidence, settledAmountMinor: '999999' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_PROVIDER_AMOUNT_MISMATCH' })
    await expect(lazy().cancellations(auditor).verifyProviderSettlement({ ...evidence, settledAt: new Date(Date.now() + 86_400_000).toISOString() }))
      .rejects.toMatchObject({ code: 'CANCELLATION_INVALID_INPUT' })

    const verified = await lazy().cancellations(auditor).verifyProviderSettlement(evidence)

    expect(verified).toMatchObject({
      operationPhase: 'PROVIDER_VERIFIED', cancellationStatus: 'FINANCIALLY_CANCELLED', providerVerified: true,
      providerReference: 'EXTRACTO-0912', providerAmountMinor: '1000000', fiscalStatus: 'CREDIT_NOTE_PENDING'
    })
    expect(verified.issues).not.toContain('PROVIDER_SETTLEMENT_UNVERIFIED')
    // La conciliación no mueve dinero ni asientos.
    expect(await returns()).toBe(returnsBefore + 1000000n)
    await books()
    expect(await outbox(operationId)).toHaveLength(1)
    // Reintento con la misma evidencia: idempotente; con otra: conflicto.
    await expect(lazy().cancellations(auditor).verifyProviderSettlement(evidence)).resolves.toMatchObject({ operationPhase: 'PROVIDER_VERIFIED' })
    await expect(lazy().cancellations(auditor).verifyProviderSettlement({ ...evidence, providerReference: 'OTRO' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_PROVIDER_ALREADY_VERIFIED' })
    expect(await outbox(operationId)).toHaveLength(1)
    expect((await lazy().cancellations(auditor).followUps()).find((f: { operationId: string }) => f.operationId === operationId))
      .toMatchObject({ nextAction: 'ISSUE_CREDIT_NOTE' })

    const credit = { operationId, documentReference: 'NC-0001', issuedAt: yesterday() }
    const issued = await lazy().cancellations(supervisor).registerCreditNote(credit)

    expect(issued).toMatchObject({ fiscalStatus: 'CREDIT_NOTE_ISSUED', fiscalDocumentReference: 'NC-0001' })
    await expect(lazy().cancellations(supervisor).registerCreditNote(credit)).resolves.toMatchObject({ fiscalStatus: 'CREDIT_NOTE_ISSUED' })
    await expect(lazy().cancellations(supervisor).registerCreditNote({ ...credit, documentReference: 'NC-0002' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_CREDIT_NOTE_ALREADY_ISSUED' })
    expect((await lazy().cancellations(auditor).followUps()).some((f: { operationId: string }) => f.operationId === operationId)).toBe(false)
  })

  it('efectivo con propina: cancela la mercancía, conserva la propina (28150501) y exige confirmar el importe conservado', async () => {
    const ref = 'CASH-TIP'
    const TIP = 5000
    const result = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashId, cashSessionId: sessionId,
      change: 0, tip: TIP, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId: cashId, amountApplied: (PRICE + TIP).toFixed(2), cashTendered: (PRICE + TIP).toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)

    expect(result).toMatchObject({ success: true })
    const tipsBefore = await read(tx => lazy().accounting.conceptBalanceMinor(tx, STORE, 'TIPS_PAYABLE'))
    const returnsBefore = await returns()
    const view = await lazy().cancellations().get(ref)

    // La propina no bloquea ni se oculta: se informa como cargo conservado.
    expect(view).toMatchObject({ canRequest: true, paymentKind: 'CASH', originalCollectedMinor: '1500000', excludedChargesMinor: '500000', blockers: [] })
    expect(view.charges).toMatchObject({ tipMinor: '500000', appliedMinor: '1500000', settledMinor: '1500000', unexplainedMinor: '0' })

    const request = { saleReference: ref, reason: 'Cliente desiste', disposition: 'RESTOCK' as const, cashSessionId: sessionId }

    await expect(lazy().cancellations().request({ ...request, idempotencyKey: 'cancel-tip-0' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_RETAINED_CHARGES_NOT_ACKNOWLEDGED' })
    await expect(lazy().cancellations().request({ ...request, idempotencyKey: 'cancel-tip-1', retainedChargesMinor: '400000' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_RETAINED_CHARGES_NOT_ACKNOWLEDGED' })
    expect(await returns()).toBe(returnsBefore)

    const done = await lazy().cancellations().request({ ...request, idempotencyKey: 'cancel-tip-2', retainedChargesMinor: '500000' })

    expect(done).toMatchObject({ operationPhase: 'RECORDED_CASH', cancellationStatus: 'FINANCIALLY_CANCELLED' })
    // Se devuelve exactamente la mercancía; la propina sigue en Propinas por pagar.
    expect(done.latestCancellationRefund.amountMinor).toBe('1000000')
    expect(await returns()).toBe(returnsBefore + 1000000n)
    expect(await read(tx => lazy().accounting.conceptBalanceMinor(tx, STORE, 'TIPS_PAYABLE'))).toBe(tipsBefore)
    await books()
  })

  it('efectivo: el cierre crea la obligación fiscal y su evento; el relay de inventario no lo consume', async () => {
    await sell('CASH-1', cashId)
    const view = await cancel('CASH-1', true)

    expect(view).toMatchObject({ operationPhase: 'RECORDED_CASH', cancellationStatus: 'FINANCIALLY_CANCELLED', fiscalStatus: 'CREDIT_NOTE_PENDING' })
    expect(await outbox(view.operationId)).toHaveLength(1)
    await lazy().relay.flushInventoryOutbox(STORE)
    expect((await outbox(view.operationId))[0].publishedAt).toBeNull()
    // Antes de cerrar no hay nota crédito que registrar.
    await sell('CASH-2', cardId)
    const pending = await cancel('CASH-2', false)

    await expect(lazy().cancellations(supervisor).registerCreditNote({ operationId: pending.operationId, documentReference: 'NC-X', issuedAt: yesterday() }))
      .rejects.toMatchObject({ code: 'CANCELLATION_CREDIT_NOTE_NOT_DUE' })
    // Reintento de la misma cancelación en efectivo: misma operación, sin segundo evento.
    await expect(cancel('CASH-1', true)).resolves.toMatchObject({ operationId: view.operationId })
    expect(await outbox(view.operationId)).toHaveLength(1)
  })

  it('retiro: la cancelación pendiente se retira sin obligación fiscal y ya no admite confirmación', async () => {
    await sell('CARD-2', cardId)
    const pending = await cancel('CARD-2', false)
    const refundId = pending.latestCancellationRefund.id
    const withdrawn = await lazy().cancellations().withdraw({ refundId, reason: 'El banco rechazó', idempotencyKey: 'card-2-no' })

    expect(withdrawn).toMatchObject({ operationPhase: 'WITHDRAWN', fiscalStatus: 'NOT_REQUIRED' })
    await expect(lazy().cancellations(supervisor).confirmExternal({ refundId, externalReference: 'BANK-2', externallyVerified: true, idempotencyKey: 'card-2-ok' }))
      .rejects.toMatchObject({ code: 'CANCELLATION_REFUND_NOT_REGISTERED' })
  })

  it('la devolución de una cancelación no se confirma ni se retira desde la API de devoluciones', async () => {
    await sell('CARD-3', cardId)
    const pending = await cancel('CARD-3', false)
    const refundId = pending.latestCancellationRefund.id
    const { saleRefundResolvers } = require('../../sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver')
    const as = (actor: { id: string }) => ({ ...context, User: { id: actor.id, restaurant: { idStore: STORE } } })

    await expect(saleRefundResolvers.Mutation.confirmExternalSaleRefund(null, {
      input: { refundId, externalReference: 'BANK-3', externallyVerified: true, idempotencyKey: 'card-3-direct' }
    }, as(supervisor))).rejects.toMatchObject({ extensions: { code: 'REFUND_MANAGED_BY_CANCELLATION' } })
    await expect(saleRefundResolvers.Mutation.cancelSaleRefund(null, {
      input: { refundId, reason: 'x', idempotencyKey: 'card-3-direct-no' }
    }, as(cashier))).rejects.toMatchObject({ extensions: { code: 'REFUND_MANAGED_BY_CANCELLATION' } })
    // Sigue pendiente y se resuelve por Cancelaciones.
    await expect(lazy().cancellations(supervisor).confirmExternal({ refundId, externalReference: 'BANK-3', externallyVerified: true, idempotencyKey: 'card-3-ok' }))
      .resolves.toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED' })
  })

  it('compare-and-set: una fase final no retrocede; un reintento atrasado no escribe', async () => {
    await sell('CAS-1', cashId)
    const view = await cancel('CAS-1', true)
    const ops = lazy().operations

    await expect(ops.advance(view.operationId, ['PENDING_EXTERNAL'], 'WITHDRAWN', supervisor.id, 'x'))
      .rejects.toMatchObject({ code: 'CANCELLATION_PHASE_CONFLICT' })
    await expect(ops.attachRefund(view.operationId, view.latestCancellationRefund.id, 'PENDING_EXTERNAL', cashier.id))
      .rejects.toMatchObject({ code: 'CANCELLATION_PHASE_CONFLICT' })
    await expect(ops.attachRefund(view.operationId, view.latestCancellationRefund.id, 'RECORDED_CASH', cashier.id)).resolves.toBeUndefined()
    await expect(ops.attachRefund(view.operationId, 'otro-reembolso', 'RECORDED_CASH', cashier.id))
      .rejects.toMatchObject({ code: 'CANCELLATION_LINK_CONFLICT' })
    expect((await ops.byId(view.operationId)).phase).toBe('RECORDED_CASH')
  })

  describe('garantías de la base de datos (escrituras directas que saltan el código)', () => {
    let operationId: string
    let saleId: string

    beforeAll(async () => {
      await sell('DB-1', cashId)
      const view = await cancel('DB-1', true)

      operationId = view.operationId
      saleId = view.saleId
    })
    const exec = (sql: (t: (n: string) => string) => string, params: Record<string, unknown> = {}) =>
      write(tx => tx.exec(sql(n => tx.table(n)), params))
    /** Sequelize envuelve el error del motor (SQLite: «Validation error»): se lee el mensaje original. */
    const failure = async (promise: Promise<unknown>): Promise<string> => {
      try { await promise } catch (error) {
        const e = error as { message: string; original?: { message?: string }; parent?: { message?: string } }

        return [e.message, e.original?.message, e.parent?.message].filter(Boolean).join(' | ')
      }
      throw new Error('La escritura directa debía fallar')
    }

    it('una fase final no cambia', async () => {
      expect(await failure(exec(t => `UPDATE ${t('sale_cancellation_operations')} SET "phase"='PENDING_EXTERNAL' WHERE "id"=:id`, { id: operationId }))).toMatch(/CANCELLATION_FINAL_PHASE_IMMUTABLE/)
    })
    it('fase fuera de dominio', async () => {
      expect(await failure(exec(t => `UPDATE ${t('sale_cancellation_operations')} SET "fiscalStatus"='INVENTADO' WHERE "id"=:id`, { id: operationId }))).toMatch(/CANCELLATION_DOMAIN_INVALID|ck_sco_fiscal_status/)
    })
    it('las operaciones y sus eventos no se borran ni se editan', async () => {
      expect(await failure(exec(t => `DELETE FROM ${t('sale_cancellation_operations')} WHERE "id"=:id`, { id: operationId }))).toMatch(/CANCELLATION_EVIDENCE_IMMUTABLE/)
      expect(await failure(exec(t => `UPDATE ${t('sale_cancellation_events')} SET "reason"='editado' WHERE "operationId"=:id`, { id: operationId }))).toMatch(/CANCELLATION_EVIDENCE_IMMUTABLE/)
      expect(await failure(exec(t => `DELETE FROM ${t('sale_cancellation_events')} WHERE "operationId"=:id`, { id: operationId }))).toMatch(/CANCELLATION_EVIDENCE_IMMUTABLE/)
    })
    it('un evento sin operación se rechaza', async () => {
      expect(await failure(exec(t => `INSERT INTO ${t('sale_cancellation_events')} ("id","idStore","operationId","phase","actorId","reason","occurredAt")
        VALUES ('ev-x',:store,'no-existe','PREPARED','x','x',:at)`, { store: STORE, at: new Date().toISOString() }))).toMatch(/CANCELLATION_EVENT_ORPHAN|fk_sce_operation/)
    })
    it('una segunda operación activa para la misma venta viola el UNIQUE parcial', async () => {
      const insert = (id: string, phase: string) => exec(t => `INSERT INTO ${t('sale_cancellation_operations')}
        ("id","idStore","saleId","saleReference","kind","phase","idempotencyKey","requestHash","refundKey","refundId","reason",
         "requestedBy","requestedAt","updatedAt","fiscalStatus","providerVerified")
        VALUES (:id,:store,:sale,'DB-1','MANUAL_REVIEW',:phase,:id,'h',NULL,NULL,'x','x',:at,:at,'NOT_EVALUATED',false)`,
      { id, store: STORE, sale: saleId, phase, at: new Date().toISOString() })

      expect(await failure(insert('dup-active', 'NEEDS_REVIEW'))).toMatch(/UNIQUE|unique|duplicate/)
      // Las retiradas no cuentan como activas.
      await expect(insert('dup-withdrawn', 'WITHDRAWN')).resolves.toBeUndefined()
    })
  })
})
