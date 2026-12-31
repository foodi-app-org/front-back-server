/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Concurrencia real de cancelaciones. En SQLite las escrituras se serializan; la prueba que vale es
 * `TEST_DB=postgres DATABASE_URL=postgres://…` (job `cancellations-postgres` del CI), donde las
 * solicitudes corren en conexiones distintas del pool y compiten por el bloqueo de la venta.
 */
const STORE = 'store-cancel-concurrency-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const cashier2 = { id: 'cashier-2', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const auditor = { id: 'auditor-1', storeId: STORE }
const auditor2 = { id: 'auditor-2', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(180_000)

const PRICE = 10000
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  cancellations: (actor = cashier) => require('../main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  repo: new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
})
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } }

describe(`Concurrencia de cancelaciones — ${process.env.TEST_DB === 'postgres' ? 'Postgres' : 'SQLite'}`, () => {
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

  const sell = async (ref: string, methodId: string) => {
    const total = PRICE.toFixed(2)
    const cash = methodId === cashId

    expect(await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId, amountApplied: total, ...(cash ? { cashTendered: total, expectedChange: '0.00' } : { authorizationReference: `AUT-${ref}` }), idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)).toMatchObject({ success: true })
  }
  const balance = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const count = (sql: (t: (n: string) => string) => string, params: object): Promise<number> => lazy().repo.read(async (tx: any) =>
    Number((await tx.query(sql((n: string) => tx.table(n)), params))[0].n))

  it('dos cajeros cancelan la misma venta a la vez (claves distintas): un solo pago y una sola operación activa', async () => {
    await sell('RACE-1', cashId)
    const before = await balance()
    const results = await Promise.allSettled([cashier, cashier2].map((actor, i) => lazy().cancellations(actor).request({
      saleReference: 'RACE-1', reason: 'Carrera', idempotencyKey: `race-${i}`, disposition: 'RESTOCK', cashSessionId: sessionId
    })))

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(before - await balance()).toBe(1000000n)
    expect(await count(t => `SELECT COUNT(*) AS "n" FROM ${t('sale_refunds')} WHERE "saleReference"=:ref`, { ref: 'RACE-1' })).toBe(1)
    expect(await count(t => `SELECT COUNT(*) AS "n" FROM ${t('sale_cancellation_operations')} WHERE "saleReference"=:ref AND "phase" <> 'WITHDRAWN'`, { ref: 'RACE-1' })).toBe(1)
  })

  it('el mismo cajero reintenta en paralelo con la misma clave: misma operación, un solo pago', async () => {
    await sell('RACE-2', cashId)
    const before = await balance()
    const input = { saleReference: 'RACE-2', reason: 'Reintento', idempotencyKey: 'race-same', disposition: 'RESTOCK', cashSessionId: sessionId }
    const results = await Promise.allSettled([0, 1, 2].map(() => lazy().cancellations().request(input)))
    const ok = results.filter((r): r is PromiseFulfilledResult<{ operationId: string }> => r.status === 'fulfilled')

    expect(ok.length).toBeGreaterThanOrEqual(1)
    expect(new Set(ok.map(r => r.value.operationId)).size).toBe(1)
    expect(before - await balance()).toBe(1000000n)
  })

  it('dos supervisores concilian y registran nota crédito a la vez: gana uno, sin doble evento', async () => {
    await sell('RACE-3', cardId)
    const pending = await lazy().cancellations().request({ saleReference: 'RACE-3', reason: 'Tarjeta', idempotencyKey: 'race-3', disposition: 'RESTOCK' })

    await lazy().cancellations(supervisor).confirmExternal({ refundId: pending.latestCancellationRefund.id, externalReference: 'BANK-3', externallyVerified: true, idempotencyKey: 'race-3-ok' })
    const settledAt = new Date(Date.now() - 3600_000).toISOString()
    const verified = await Promise.allSettled([auditor, auditor2].map((actor, i) => lazy().cancellations(actor).verifyProviderSettlement({
      operationId: pending.operationId, providerReference: `EXT-${i}`, settledAmountMinor: '1000000', settledAt
    })))

    expect(verified.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const notes = await Promise.allSettled(['NC-A', 'NC-B'].map(ref => lazy().cancellations(supervisor).registerCreditNote({
      operationId: pending.operationId, documentReference: ref, issuedAt: settledAt
    })))

    expect(notes.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await count(t => `SELECT COUNT(*) AS "n" FROM ${t('outbox_events')} WHERE "type"='SALE_CANCELLATION_CREDIT_NOTE_REQUIRED' AND "payload" LIKE :op`,
      { op: `%${pending.operationId}%` })).toBe(1)
  })
})
