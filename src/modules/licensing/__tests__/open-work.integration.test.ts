/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** What a store without a plan left open, read from a tenant built by the real migrations and written by each real module. */
const STORE = 'open-work-it'
const TABLE = '44444444-4444-4444-8444-444444444444'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })
const actor = { id: 'owner-1', storeId: STORE }

jest.setTimeout(120_000)

describe('hasOpenWork — integración SQLite', () => {
  let hasOpenWork: typeof import('../infrastructure/open-work.reader').hasOpenWork
  let hasOpenOrders: typeof import('../infrastructure/open-work.reader').hasOpenOrders
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ hasOpenWork, hasOpenOrders } = await import('../infrastructure/open-work.reader'))
    const now = new Date().toISOString()

    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES (:id,'Mesa 1',4,'Salón',1,:now,:now)`, { id: TABLE, now })
  })
  afterAll(() => sandbox.teardown())
  afterEach(async () => { expect(await hasOpenWork(STORE, 'owner-1')).toBe(false) })

  it('sin nada abierto, o sin tablas todavía → false', async () => {
    expect(await hasOpenWork(STORE, 'owner-1')).toBe(false)
    expect(await hasOpenWork('store-without-tables', 'owner-1')).toBe(false)
  })

  it('una mesa abierta o con la cuenta pedida; cancelada, no', async () => {
    const { TableSessionsFactory } = await import('../../tables/main/factories/table-sessions.factory')
    const service = TableSessionsFactory(STORE)
    const { session } = await service.open({ tableId: TABLE }, actor)

    expect(await hasOpenWork(STORE, 'owner-1')).toBe(true)
    expect(await hasOpenOrders(STORE)).toBe(true)
    await exec(`UPDATE ${table('table_sessions')} SET "idStore"='other-store'`)
    expect(await hasOpenWork(STORE, 'owner-1')).toBe(false)
    await exec(`UPDATE ${table('table_sessions')} SET "idStore"=:store`, { store: STORE })
    await exec(`UPDATE ${table('table_sessions')} SET "status"='PAYMENT_PENDING' WHERE "sessionId"=:id`, { id: session.sessionId })
    expect(await hasOpenWork(STORE, 'owner-1')).toBe(true)
    await service.cancel({ sessionId: session.sessionId, reason: 'Prueba' }, actor, { canApprove: true })
  })

  it('un pedido en espera pendiente o tomado; cancelado, no', async () => {
    const { PendingSalesFactory } = await import('../../pending_sales/main/factories/pending-sales.factory')
    const service = PendingSalesFactory(STORE)
    const snapshot = JSON.stringify({ products: [{ pId: 'p-1', pName: 'Combo', ProQuantity: 1, ProPrice: 1000 }], values: {} })

    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pId: 'p-1', pName: 'Combo', pCode: 'P1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 10, manageStock: true
    } as never)
    await service.save({ id: 'order_open_1', ticket: 'ESP-1', itemCount: 1, total: '1000', snapshot, itemsSummary: 'Combo' } as never, 'owner-1')
    expect(await hasOpenWork(STORE, 'owner-1')).toBe(true)
    await service.claim('order_open_1', 'owner-1')
    expect(await hasOpenWork(STORE, 'owner-1')).toBe(true)
    await service.setStatus('order_open_1', 'CANCELLED', 'owner-1')
  })

  it('un turno de caja en cualquier estado distinto de cerrado', async () => {
    const { CashServicesTenantFactory } = await import('../../cash_management/main/factories/cash-services.factory')
    const { operations, financialMethodReader } = CashServicesTenantFactory(actor as never)
    const register = await operations.saveRegister({ code: 'C1', name: 'Caja', defaultFloat: '50000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true } as never)
    const cash = (await financialMethodReader.findAll(STORE)).find((method: { financialKind: string }) => method.financialKind === 'CASH')!
    const shift = await operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo',
      idempotencyKey: 'open-work-1', selectedPaymentMethodIds: [cash.payId]
    } as never)

    for (const status of ['OPEN', 'CLOSING', 'PENDING_APPROVAL']) {
      await exec(`UPDATE ${table('cash_sessions')} SET "status"=:status WHERE "id"=:id`, { status, id: shift.id })
      expect(await hasOpenWork(STORE, 'owner-1')).toBe(true)
      // Only its operator can close it; it is not an order either.
      expect(await hasOpenWork(STORE, 'someone-else')).toBe(false)
      expect(await hasOpenOrders(STORE)).toBe(false)
    }
    await exec(`UPDATE ${table('cash_sessions')} SET "status"='OPEN' WHERE "id"=:id`, { id: shift.id })
    const version = async (): Promise<number> => (await operations.getSession(shift.id)).version

    await operations.begin(shift.id, await version())
    await operations.count({
      sessionId: shift.id, phase: 'CLOSING', version: await version(), details: [{ denominationMinor: '5000000', quantity: 1 }], idempotencyKey: 'open-work-count'
    } as never)
    await operations.finalize({
      sessionId: shift.id, version: await version(), retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: 'open-work-close'
    } as never)
  })
})
