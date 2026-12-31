/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * «N en pedidos» de un producto SIN control de inventario, contra un tenant SQLite real: no reserva nada,
 * así que la cifra, el aviso en tiempo real y el localizador salen de las líneas de mesa y de la lista de espera.
 */
const STORE = 'open-units-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Unidades en pedidos sin control de inventario — integración SQLite', () => {
  let TableSessionService: typeof import('../../tables/application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../../tables/infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let PendingSalesFactory: typeof import('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory
  let LocateCommitmentsUseCase: typeof import('../application/use-cases/locate-commitments.usecase').LocateCommitmentsUseCase
  let loadOpenOrderUnits: typeof import('../infrastructure/reservations/open-order-units').loadOpenOrderUnits
  let SequelizeCashRepository: typeof import('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const catalog = {
    product: async (pId: string) => ({ pId, name: pId, unitPriceMinor: '100000' }),
    extras: async () => []
  }
  const tables = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: () => undefined })
  const waiter = { id: 'waiter-1', storeId: STORE }
  const read = <T>(work: Parameters<InstanceType<typeof SequelizeCashRepository>['transaction']>[0]) => {
    const cash = new SequelizeCashRepository(STORE)

    return (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(work as never) as Promise<T>
  }
  const units = async (pIds?: string[]) => await read<Map<string, number>>((tx => loadOpenOrderUnits(tx, STORE, pIds)) as never)
  const locate = async (unitId: string) => await new LocateCommitmentsUseCase(STORE, ((work: never) => read(work)) as never)
    .execute({ unitType: 'PRODUCT', unitId }, { userId: 'owner-1', scopes: { tables: 'ALL', orders: 'ALL' }, isOwner: true })
  /** Productos avisados por la outbox desde `since` (publicados o no). */
  const announced = async (since: string): Promise<Set<string>> => {
    const [rows] = await sandbox.db.connect().query(`SELECT "payload" FROM ${table('outbox_events')} WHERE "createdAt">=:since`, { replacements: { since } }) as [Array<{ payload: string }>, unknown]

    return new Set(rows.flatMap(row => ((JSON.parse(row.payload) as { units?: Array<{ unitId: string }> }).units ?? []).map(unit => unit.unitId)))
  }
  let sessionId = ''

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../../tables/application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../../tables/infrastructure/repositories/sequelize-table-session.repository'))
    ;({ PendingSalesFactory } = await import('../../pending_sales/main/factories/pending-sales.factory'))
    ;({ LocateCommitmentsUseCase } = await import('../application/use-cases/locate-commitments.usecase'))
    ;({ loadOpenOrderUnits } = await import('../infrastructure/reservations/open-order-units'))
    ;({ SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'burger', pName: 'Hamburguesa', pCode: 'B1', pState: 1, sTateLogistic: 1, ProPrice: 17000, stock: 0, manageStock: false } as never)
    await models.Product.schema(sandbox.db.tenant).create({ pId: 'combo', pName: 'Combo', pCode: 'C1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 20, manageStock: true } as never)
    const now = new Date().toISOString()

    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES ('22222222-2222-4222-8222-222222222222','Mesa 2',4,'Salón',1,:now,:now)`, { now })
    const { session } = await tables().open({ tableId: '22222222-2222-4222-8222-222222222222' }, waiter)

    sessionId = session.sessionId
  })
  afterAll(() => sandbox.teardown())

  it('enviar a la mesa cuenta las unidades aunque el producto no reserve inventario', async () => {
    expect((await units()).get('burger')).toBeUndefined()
    await tables().addItems({ sessionId, items: [{ pId: 'burger', quantity: 1, extras: [] }, { pId: 'combo', quantity: 2, extras: [] }] }, waiter)
    await tables().addItems({ sessionId, items: [{ pId: 'burger', quantity: 2, extras: [] }] }, waiter)

    expect((await units()).get('burger')).toBe(3)
    expect(await units(['burger'])).toEqual(new Map([['burger', 3]]))
    expect(await units([])).toEqual(new Map())
    // Sigue sin reservar: la disponibilidad no cambia de reglas.
    const [reservations] = await sandbox.db.connect().query(`SELECT "unitId" FROM ${table('inventory_reservations')} WHERE "unitId"='burger'`) as [unknown[], unknown]

    expect(reservations).toHaveLength(0)
  })

  it('suma los pedidos en espera activos y los deja de contar al cancelarlos', async () => {
    const pending = PendingSalesFactory(STORE)

    await pending.save({
      id: 'order_open_0001', ticket: 'ESP-O1', itemCount: 4, total: '68000', itemsSummary: 'Hamburguesa', customerName: 'Ana',
      snapshot: JSON.stringify({ products: [{ pId: 'burger', pName: 'Hamburguesa', ProQuantity: 4, ProPrice: 17000 }], values: {} })
    }, 'cashier-1')
    expect((await units()).get('burger')).toBe(7)

    const view = await locate('burger')

    expect(view).toMatchObject({ managed: false, inconsistent: false, totalOutstanding: 7, deniedOutstanding: 0 })
    expect(view.entries.find(entry => entry.source === 'TABLE')).toMatchObject({ outstanding: 3, access: 'ALLOWED', anomaly: null, detail: { tableName: 'Mesa 2' } })
    expect(view.entries.find(entry => entry.source === 'WAITLIST')).toMatchObject({ outstanding: 4, access: 'ALLOWED', detail: { ticket: 'ESP-O1', customerName: 'Ana' } })
    // Con control de inventario el localizador sigue leyendo reservas.
    expect(await locate('combo')).toMatchObject({ managed: true, reserved: 2, totalOutstanding: 2 })

    const since = new Date().toISOString()

    await pending.remove('order_open_0001', 'cashier-1')
    expect((await units()).get('burger')).toBe(3)
    expect((await announced(since)).has('burger')).toBe(true)
  })

  it('anular una línea descuenta y avisa del producto por la outbox', async () => {
    const [lines] = await sandbox.db.connect().query(`SELECT "itemId" FROM ${table('table_session_items')} WHERE "pId"='burger' AND "quantity"=2`) as [Array<{ itemId: string }>, unknown]
    const since = new Date().toISOString()

    await tables().voidItem({ sessionId, itemId: lines[0].itemId, reason: 'Error de carga' }, waiter)

    expect((await units()).get('burger')).toBe(1)
    expect((await announced(since)).has('burger')).toBe(true)
  })

  it('el evento publicado lleva las unidades en pedidos de cada producto', async () => {
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const { flushInventoryOutbox } = await import('../infrastructure/outbox/inventory-outbox.relay')
    const { InventoryLedger } = await import('../infrastructure/reservations/inventory-ledger')
    const published: Array<{ payload: { units: Array<{ unitId: string, openOrders?: number }> } }> = []
    const spy = jest.spyOn(eventBus, 'publish').mockImplementation(((event: never) => { published.push(event) }) as never)

    try {
      await new SequelizeCashRepository(STORE).transaction(async tx => { await new InventoryLedger(tx, STORE).enqueue([{ unitType: 'PRODUCT', unitId: 'burger' }, { unitType: 'PRODUCT', unitId: 'combo' }]) })
      // Un flush programado por la prueba anterior puede estar en curso: el relay repite al terminar, se espera a que salga lo encolado aquí.
      for (let attempt = 0; attempt < 40 && !published.some(event => event.payload.units.some(unit => unit.unitId === 'combo')); attempt++) {
        await flushInventoryOutbox(STORE)
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    } finally { spy.mockRestore() }
    const sent = new Map(published.flatMap(event => event.payload.units).map(unit => [unit.unitId, unit.openOrders]))

    expect(sent.get('burger')).toBe(1)
    expect(sent.get('combo')).toBe(2)
  })

  it('cancelar la cuenta deja el producto sin unidades en pedidos y lo avisa', async () => {
    const since = new Date().toISOString()

    await tables().cancel({ sessionId, reason: 'Se fueron' }, waiter, { canApprove: true } as never)

    expect((await units()).get('burger')).toBeUndefined()
    expect((await announced(since)).has('burger')).toBe(true)
    expect((await locate('burger')).entries).toHaveLength(0)
  })
})
