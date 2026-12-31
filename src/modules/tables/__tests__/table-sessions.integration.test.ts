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
    // ADR-P10: the table snapshot of a sale lives in its partition header (sale_p_<period>).
    const columns = await sql<{ name: string }>(`PRAGMA table_info(${table('sale_p_all')})`)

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
    expect(await errorCode(service().open({ tableId: 'x\' OR 1=1 --' }, actor))).toBe('TABLE_NOT_FOUND')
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

  it('no se puede desactivar una mesa ocupada; abrir y desactivar a la vez nunca deja una cuenta en mesa inactiva', async () => {
    const { TableServicesFactory } = await import('../infrastructure/services')
    const { TableCatalogError } = await import('../application/use-cases/manage-tables.usecase')
    const manage = TableServicesFactory(STORE).manage
    const T2 = '22222222-2222-4222-8222-222222222222'
    const catalogCode = async (promise: Promise<unknown>) => {
      try { await promise

 return 'OK' } catch (error) {
        if (error instanceof TableCatalogError || error instanceof TableSessionError) return (error as { code: string }).code
        throw error
      }
    }
    const tableState = async () => Number((await sql<{ s: number }>(`SELECT "tableState" AS "s" FROM ${table('store_tables')} WHERE "tableId"=:id`, { id: T2 }))[0].s)
    const openTabs = async () => Number((await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('table_sessions')} WHERE "tableId"=:id AND "status" IN ('OPEN','PAYMENT_PENDING')`, { id: T2 }))[0].n)

    await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })

    // Ocupada: rechazo y la mesa sigue activa.
    const { session } = await service().open({ tableId: T2 }, actor)

    expect(await catalogCode(manage.update(T2, { active: false }))).toBe('TABLE_HAS_OPEN_SESSION')
    expect(await tableState()).toBe(1)

    // Libre (cuenta cancelada): se desactiva, y abrir cuenta en ella se rechaza.
    await service().cancel({ sessionId: session.sessionId, reason: 'prueba' }, actor, { canApprove: true })
    expect(await manage.update(T2, { active: false })).toMatchObject({ tableState: 0 })
    expect(await catalogCode(service().open({ tableId: T2 }, actor))).toBe('TABLE_INACTIVE')

    // Carrera: reactivar y luego abrir + desactivar a la vez (10 veces).
    for (let round = 0; round < 10; round++) {
      await manage.update(T2, { active: true })
      await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })
      const [opened, deactivated] = await Promise.all([catalogCode(service().open({ tableId: T2 }, actor)), catalogCode(manage.update(T2, { active: false }))])

      // Exactly one wins; never an open tab on an inactive table.
      expect([opened, deactivated].filter(code => code === 'OK')).toHaveLength(1)
      expect((await tableState()) === 0 && (await openTabs()) > 0).toBe(false)
    }
    await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })
    await manage.update(T2, { active: true })
  })

  it('alcance OWN: otra cuenta es FORBIDDEN y sale restringida en el salón; reenviar la clave tras reasignar no filtra el detalle', async () => {
    const T2 = '22222222-2222-4222-8222-222222222222'
    const mine = { id: 'waiter-own-1', storeId: STORE, scope: 'OWN' as const }
    const other = { id: 'waiter-own-2', storeId: STORE, scope: 'OWN' as const }

    await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })
    const { session } = await service().open({ tableId: T2 }, mine)

    expect(await errorCode(service().get(session.sessionId, other))).toBe('TABLE_SESSION_FORBIDDEN')
    expect((await service().get(session.sessionId, mine))?.session.sessionId).toBe(session.sessionId)
    expect((await service().floor(other)).find(e => e.table.tableId === T2)).toMatchObject({ restricted: true, session: null })
    expect((await service().floor(mine)).find(e => e.table.tableId === T2)).toMatchObject({ restricted: false, session: { session: { sessionId: session.sessionId } } })

    // Idempotent replay after the tab was reassigned away from the OWN actor.
    await service().update({ sessionId: session.sessionId, guests: 3, requestKey: 'it-own-upd-00001' }, mine)
    await service().assign({ sessionId: session.sessionId, assignee: other.id }, actor)
    expect(await errorCode(service().update({ sessionId: session.sessionId, guests: 3, requestKey: 'it-own-upd-00001' }, mine))).toBe('TABLE_SESSION_FORBIDDEN')
    // Another user reusing the key gets a conflict, never the original result.
    expect(await errorCode(service().update({ sessionId: session.sessionId, guests: 3, requestKey: 'it-own-upd-00001' }, actor))).toBe('TABLE_SESSION_REQUEST_CONFLICT')

    // OWN hands its tab over and retries with the same key (lost response): applied → success without the tab.
    const handOver = { sessionId: session.sessionId, assignee: 'waiter-own-3', requestKey: 'it-own-asg-00001' }

    expect(await service().assign(handOver, other)).toMatchObject({ session: { assignedTo: 'waiter-own-3' } })
    expect(await service().assign(handOver, other)).toBeNull()
    expect(await errorCode(service().get(session.sessionId, other))).toBe('TABLE_SESSION_FORBIDDEN')
    // The same key from someone else is still a conflict; other replays of a lost tab stay FORBIDDEN.
    expect(await errorCode(service().assign(handOver, mine))).toBe('TABLE_SESSION_REQUEST_CONFLICT')
    expect(await errorCode(service().update({ sessionId: session.sessionId, guests: 3, requestKey: 'it-own-upd-00001' }, mine))).toBe('TABLE_SESSION_FORBIDDEN')

    await service().cancel({ sessionId: session.sessionId, reason: 'prueba' }, actor, { canApprove: true })
    await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })
  })

  it('asignar: fromAssignee usa la regla de handlesTab (responsable no-persona → quien abrió)', async () => {
    const T2 = '22222222-2222-4222-8222-222222222222'
    const { session } = await service().open({ tableId: T2 }, actor)

    await exec(`UPDATE ${table('table_sessions')} SET "assignedTo"='system' WHERE "sessionId"=:id`, { id: session.sessionId })
    await service().assign({ sessionId: session.sessionId, assignee: 'waiter-9' }, actor)
    const [event] = await sql<{ payload: string }>(`SELECT "payload" FROM ${table('table_session_events')} WHERE "sessionId"=:id AND "type"='TABLE_SESSION_ASSIGNED'`, { id: session.sessionId })
    const payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload

    expect(payload).toMatchObject({ fromAssignee: actor.id, toAssignee: 'waiter-9' })
    // Reasignar al mismo responsable efectivo se rechaza aunque la columna diga otra cosa.
    await exec(`UPDATE ${table('table_sessions')} SET "assignedTo"='system' WHERE "sessionId"=:id`, { id: session.sessionId })
    expect(await errorCode(service().assign({ sessionId: session.sessionId, assignee: actor.id }, actor))).toBe('TABLE_SESSION_INVALID_INPUT')

    await service().cancel({ sessionId: session.sessionId, reason: 'prueba' }, actor, { canApprove: true })
    await exec(`DELETE FROM ${table('table_sessions')} WHERE "tableId"=:id`, { id: T2 })
  })

  it('historial OWN: filtra en la consulta, así una cuenta propia antigua no queda oculta tras el LIMIT', async () => {
    const T2 = '22222222-2222-4222-8222-222222222222'
    const insert = (sessionId: string, openedBy: string, assignedTo: string | null, openedAt: string) => exec(`INSERT INTO ${table('table_sessions')}
      ("sessionId","idStore","tableId","status","version","nextOrderNumber","openedBy","assignedTo","openedAt","updatedAt")
      VALUES (:sessionId,:store,:tableId,'CANCELLED',1,1,:openedBy,:assignedTo,:openedAt,:openedAt)`, { sessionId, store: STORE, tableId: T2, openedBy, assignedTo, openedAt })

    await insert('hist-own-old', 'waiter-hist', 'system', '2020-01-01T00:00:00.000Z')
    for (const n of [1, 2, 3]) await insert(`hist-other-${n}`, 'waiter-hist-other', null, `2021-01-0${n}T00:00:00.000Z`)
    try {
      const own = await service().history(T2, 2, { id: 'waiter-hist', storeId: STORE, scope: 'OWN' })

      expect(own.map(view => view.session.sessionId)).toEqual(['hist-own-old'])
      const other = await service().history(T2, 2, { id: 'waiter-hist-other', storeId: STORE, scope: 'OWN' })

      expect(other.map(view => view.session.sessionId)).toEqual(['hist-other-3', 'hist-other-2'])
    } finally {
      await exec(`DELETE FROM ${table('table_sessions')} WHERE "sessionId" LIKE 'hist-%'`)
    }
  })
})
