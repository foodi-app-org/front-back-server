/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Table sessions against a real SQLite tenant built by the REAL migrations:
 * SQL of the repository, the partial unique index, transactions and rollback.
 */
const STORE = 'tables-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Sesiones de mesa — integración SQLite', () => {
  // Loaded lazily: the sandbox wires the database before any repository module is imported.
  let TableSessionService: typeof import('../application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let TableSessionError: typeof import('../domain/table-session').TableSessionError

  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }

  const catalog = {
    product: async (pId: string) => ({ pId, name: `Producto ${pId}`, unitPriceMinor: '1250050' }),
    extras: async () => []
  }
  const actor = { id: 'waiter-1', storeId: STORE }
  const published: string[] = []
  const service = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: e => { published.push(e.eventType) } })
  const errorCode = async (promise: Promise<unknown>) => {
    try { await promise } catch (error) { if (error instanceof TableSessionError) return error.code; throw error }

    return 'OK'
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../infrastructure/repositories/sequelize-table-session.repository'))
    ;({ TableSessionError } = await import('../domain/table-session'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')
    // Real product: reservations lock and read the catalog row (stock 100, managed).
    await models.Product.schema(sandbox.db.tenant).create({
      pId: 'p-1', pName: 'Producto p-1', pCode: 'P1', pState: 1, sTateLogistic: 1, ProPrice: 12500.5, stock: 100, manageStock: true
    } as never)
    const now = new Date().toISOString()
    for (const [tableId, name, state] of [['11111111-1111-4111-8111-111111111111', 'Mesa 1', 1], ['22222222-2222-4222-8222-222222222222', 'Mesa 2', 1], ['33333333-3333-4333-8333-333333333333', 'Mesa 3', 0]] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',:state,:now,:now)`, { tableId, name, state, now })
    }
  })
  afterAll(() => sandbox.teardown())

  it('las migraciones crean las tablas de sesiones y las columnas de mesa de la venta', async () => {
    const columns = await sql<{ name: string }>(`PRAGMA table_info(${table('orders_statuses')})`)
    expect(columns.map(c => c.name)).toEqual(expect.arrayContaining(['tableNameSnapshot', 'tableSectionSnapshot', 'tableSessionId']))
    for (const name of ['table_sessions', 'table_session_items', 'table_session_events']) {
      expect(await sql(`SELECT * FROM ${table(name)} LIMIT 1`)).toEqual([])
    }
  })

  it('el índice único parcial impide dos sesiones activas en la misma mesa', async () => {
    const now = new Date().toISOString()
    const insert = (sessionId: string, status: string) => exec(`INSERT INTO ${table('table_sessions')}
      ("sessionId","idStore","tableId","status","version","nextOrderNumber","openedBy","openedAt","updatedAt")
      VALUES (:sessionId,:store,'22222222-2222-4222-8222-222222222222',:status,1,1,'x',:now,:now)`, { sessionId, store: STORE, status, now })
    await insert('raw-closed-1', 'CLOSED')
    await insert('raw-closed-2', 'CLOSED')
    await insert('raw-open-1', 'OPEN')
    try {
      await expect(insert('raw-open-2', 'PAYMENT_PENDING')).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError' })
    } finally {
      await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"='22222222-2222-4222-8222-222222222222'`)
    }
  })

  it('abrir, pedir, consultar salón: SQL real, totales exactos, ocupación derivada', async () => {
    const { session } = await service().open({ tableId: '11111111-1111-4111-8111-111111111111', guests: 2, requestKey: 'it-open-000001' }, actor)
    const added = await service().addItems({ sessionId: session.sessionId, expectedVersion: 1, items: [{ pId: 'p-1', quantity: 2 }] }, actor)
    // 2 × 12500.50 = 25001.00
    expect(added.totals.consumedMinor.toString()).toBe('2500100')
    expect(added.items[0]).toMatchObject({ unitPriceMinor: '1250050', lineTotalMinor: '2500100', orderNumber: 1 })
    const floor = await service().floor()
    expect(floor.find(e => e.table.tableId === '11111111-1111-4111-8111-111111111111')).toMatchObject({ status: 'OCCUPIED' })
    expect(floor.find(e => e.table.tableId === '33333333-3333-4333-8333-333333333333')).toMatchObject({ status: 'INACTIVE' })
    // Same request again: applied once.
    const replay = await service().open({ tableId: '11111111-1111-4111-8111-111111111111', guests: 2, requestKey: 'it-open-000001' }, actor)
    expect(replay.session.sessionId).toBe(session.sessionId)
  })

  it('un id de mesa que no es UUID no llega a la base de datos', async () => {
    expect(await errorCode(service().open({ tableId: "x' OR 1=1 --" }, actor))).toBe('TABLE_NOT_FOUND')
  })

  // SQLite serializes writers (the cash repository queues transactions): this proves the outcome
  // under the real repository; the race itself is covered by the partial unique index test above.
  it('dos aperturas simultáneas de la misma mesa: exactamente una gana', async () => {
    const results = await Promise.all([errorCode(service().open({ tableId: '22222222-2222-4222-8222-222222222222' }, actor)), errorCode(service().open({ tableId: '22222222-2222-4222-8222-222222222222' }, actor))])
    expect(results.sort()).toEqual(['OK', 'TABLE_ALREADY_OPEN'])
    const [{ n }] = await sql<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table('table_sessions')} WHERE "tableId"='22222222-2222-4222-8222-222222222222' AND "status" IN ('OPEN','PAYMENT_PENDING')`)
    expect(Number(n)).toBe(1)
  })

  it('liquidar en la transacción de la venta: si la venta falla, la cuenta sigue abierta', async () => {
    const repository = new SequelizeTableSessionRepository(STORE)
    const [active] = await sql<{ sessionId: string; version: number }>(
      `SELECT "sessionId","version" FROM ${table('table_sessions')} WHERE "tableId"='11111111-1111-4111-8111-111111111111' AND "status"='OPEN'`)
    const input = {
      storeId: STORE, sessionId: active.sessionId, tableId: '11111111-1111-4111-8111-111111111111', expectedVersion: Number(active.version), saleId: 'it-sale-1',
      saleReference: 'IT-SALE-1', saleTotal: '25001.00', lines: [{ pId: 'p-1', quantity: 2, extras: [] }], actorId: 'cashier-1',
      currentPrice: async () => '1250050',
      currentExtraPrice: async () => null
    }
    await expect(sandbox.db.connect().transaction(async tx => {
      await TableSessionService.settle(repository.bind(tx), input)
      throw new Error('payment failed after settle')
    })).rejects.toThrow('payment failed')
    const [stillOpen] = await sql<{ status: string }>(`SELECT "status" FROM ${table('table_sessions')} WHERE "sessionId"=:id`, { id: active.sessionId })
    expect(stillOpen.status).toBe('OPEN')

    await sandbox.db.connect().transaction(tx => TableSessionService.settle(repository.bind(tx), input))
    const [closed] = await sql<{ status: string; saleId: string; settledTotal: string }>(
      `SELECT "status","saleId","settledTotal" FROM ${table('table_sessions')} WHERE "sessionId"=:id`, { id: active.sessionId })
    expect(closed).toMatchObject({ status: 'CLOSED', saleId: 'it-sale-1', settledTotal: '25001.00' })
    expect((await service().floor()).find(e => e.table.tableId === '11111111-1111-4111-8111-111111111111')?.status).toBe('AVAILABLE')
    const history = await service().history('11111111-1111-4111-8111-111111111111', 5)
    expect(history.map(entry => entry.session.status)).toEqual(['CLOSED'])
  })

  it('el menú incluye Salón y SUPERADMIN puede operarlo', async () => {
    const [floor] = await sql<{ view: string }>(`SELECT "view" FROM ${table('sub_modules')} WHERE "smPath"='tables'`)
    expect(floor.view).toBe('tables')
    const [role] = await sql<{ permissions: string }>(`SELECT "permissions" FROM ${table('roles')} WHERE "name"='SUPERADMIN'`)
    const permissions = typeof role.permissions === 'string' ? JSON.parse(role.permissions) : role.permissions
    expect(permissions.tables).toEqual(expect.arrayContaining(['read', 'create', 'update', 'cancel', 'approve']))
  })
})
