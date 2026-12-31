/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * "Unificar mesas" and "separar" against a real SQLite tenant built by the REAL migrations:
 * links table + partial unique index, lines and stock reservations moved in one transaction,
 * groups freed by cancel / settle, and joined tables protected from open, transfer and deactivation.
 */
const STORE = 'tables-groups-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T4 = '44444444-4444-4444-8444-444444444444'
const T5 = '55555555-5555-4555-8555-555555555555'

describe('Unificar mesas — integración SQLite', () => {
  let TableSessionService: typeof import('../application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let TableSessionError: typeof import('../domain/table-session').TableSessionError
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const catalog = {
    product: async (pId: string) => ({ pId, name: `Producto ${pId}`, unitPriceMinor: '1000000' }),
    extras: async () => []
  }
  const actor = { id: 'waiter-1', storeId: STORE }
  const service = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: () => undefined })
  const errorCode = async (promise: Promise<unknown>) => {
    try { await promise } catch (error) { if (error instanceof TableSessionError) return error.code; throw error }

    return 'OK'
  }
  /** Units of p-1 still committed by ACTIVE reservations (what availability subtracts). */
  const reserved = async () => Number((await sql<{ n: number | null }>(
    `SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "n" FROM ${table('inventory_reservations')} WHERE "unitId"='p-1' AND "status"='ACTIVE'`))[0]?.n ?? 0)
  const openWith = async (tableId: string, quantity: number) => {
    const opened = await service().open({ tableId }, actor)

    return service().addItems({ sessionId: opened.session.sessionId, expectedVersion: 1, items: [{ pId: 'p-1', quantity }] }, actor)
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../infrastructure/repositories/sequelize-table-session.repository'))
    ;({ TableSessionError } = await import('../domain/table-session'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({
      pId: 'p-1', pName: 'Producto p-1', pCode: 'P1', pState: 1, sTateLogistic: 1, ProPrice: 10000, stock: 100, manageStock: true
    } as never)
    const now = new Date().toISOString()

    for (const [tableId, name] of [[T1, 'Mesa 1'], [T2, 'Mesa 2'], [T4, 'Mesa 4'], [T5, 'Mesa 5']] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name, now })
    }
  })
  afterAll(() => sandbox.teardown())

  it('la migración crea los vínculos con índice único parcial y la columna mergedIntoSessionId', async () => {
    const columns = await sql<{ name: string }>(`PRAGMA table_info(${table('table_sessions')})`)

    expect(columns.map(c => c.name)).toContain('mergedIntoSessionId')
    const insert = (linkId: string, unlinkedAt: string | null) => exec(`INSERT INTO ${table('table_session_tables')}
      ("linkId","idStore","sessionId","tableId","linkedBy","linkedAt","unlinkedAt") VALUES (:linkId,:store,'s-x',:tableId,'x',:now,:unlinkedAt)`,
    { linkId, store: STORE, tableId: T5, now: new Date().toISOString(), unlinkedAt })

    await insert('raw-1', new Date().toISOString())
    await insert('raw-2', null)
    try {
      await expect(insert('raw-3', null)).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError' })
    } finally {
      await exec(`DELETE FROM ${table('table_session_tables')}`)
    }
  })

  it('une una cuenta y agrupa una mesa libre: líneas y reservas se mueven sin tocar el stock comprometido', async () => {
    const host = await openWith(T1, 2)
    const guest = await openWith(T2, 3)

    expect(await reserved()).toBe(5)

    const view = await service().joinTables({
      sessionId: host.session.sessionId, expectedVersion: host.session.version, tableIds: [T2, T4],
      expectedVersions: { [guest.session.sessionId]: guest.session.version }
    }, actor)

    expect(view.items.map(item => [item.quantity, item.orderNumber])).toEqual([[2, 1], [3, 2]])
    // Same committed units, now all on the host tab and table.
    expect(await reserved()).toBe(5)
    const rows = await sql<{ sessionId: string, tableId: string }>(`SELECT DISTINCT "sessionId","tableId" FROM ${table('inventory_reservations')} WHERE "status"='ACTIVE'`)

    expect(rows).toEqual([{ sessionId: host.session.sessionId, tableId: T1 }])
    const [merged] = await sql<{ status: string, mergedIntoSessionId: string }>(
      `SELECT "status","mergedIntoSessionId" FROM ${table('table_sessions')} WHERE "sessionId"=:id`, { id: guest.session.sessionId })

    expect(merged).toEqual({ status: 'MERGED', mergedIntoSessionId: host.session.sessionId })

    const floor = await service().floor()

    expect([T1, T2, T4, T5].map(id => floor.find(entry => entry.table.tableId === id)?.status)).toEqual(['OCCUPIED', 'OCCUPIED', 'OCCUPIED', 'AVAILABLE'])
    expect(await errorCode(service().open({ tableId: T4 }, actor))).toBe('TABLE_LINKED')
    // A joined table is serving a tab: it cannot be deactivated.
    const { SequelizeTableRepository } = await import('../infrastructure/repositories/sequelize.controller.repository')

    expect(await new SequelizeTableRepository(sandbox.db.tenant).deactivateIfFree(T4)).toBe('busy')
    // "Crear venta" on a joined table (no tableSessionId) is rejected: it is charged through the group's tab.
    const { tableSessionSettlement } = await import('../main/factories/table-sessions.factory')
    const settlement = tableSessionSettlement(STORE)
    const open = await sandbox.db.connect().transaction(async transaction =>
      [await settlement.hasOpenTab?.(T1, transaction), await settlement.hasOpenTab?.(T4, transaction), await settlement.hasOpenTab?.(T5, transaction)])

    expect(open).toEqual([true, true, false])
  })

  it('separar a una mesa libre abre su cuenta y se lleva sus reservas', async () => {
    const [host] = (await service().floor()).filter(entry => entry.table.tableId === T1).map(entry => entry.session!)
    const line = host.items.find(item => item.quantity === 3)!

    await service().moveItems({ sessionId: host.session.sessionId, expectedVersion: host.session.version, itemIds: [line.itemId], toTableId: T5 }, actor)
    const [moved] = await sql<{ sessionId: string, tableId: string }>(`SELECT "sessionId","tableId" FROM ${table('inventory_reservations')} WHERE "sourceId"=:id`, { id: line.itemId })

    expect(moved.tableId).toBe(T5)
    const [created] = await sql<{ sessionId: string, status: string }>(`SELECT "sessionId","status" FROM ${table('table_sessions')} WHERE "tableId"=:t AND "status"='OPEN'`, { t: T5 })

    expect(moved.sessionId).toBe(created.sessionId)
    expect(await reserved()).toBe(5)
    // Only reservations of the source tab move: another tab's line is not touched.
    const kept = host.items.find(item => item.quantity === 2)!

    await new SequelizeTableSessionRepository(STORE).transaction(tx => tx.moveReservations([kept.itemId], created.sessionId, created.sessionId, T5))
    expect(await sql(`SELECT "sessionId","tableId" FROM ${table('inventory_reservations')} WHERE "sourceId"=:id`, { id: kept.itemId }))
      .toEqual([{ sessionId: host.session.sessionId, tableId: T1 }])
  })

  it('sin la tabla de vínculos (migración fallida) el salón sigue: sin vínculos, sin bloqueo; unir sí falla', async () => {
    const { linksTableExists } = await import('../infrastructure/repositories/sequelize-table-session.repository')

    expect(await linksTableExists(sql, table('table_session_tables'))).toBe(true)
    expect(await linksTableExists(sql, table('missing_links'))).toBe(false)
    // Postgres: schema-qualified name checked in information_schema.
    const seen: Array<Record<string, unknown>> = []

    expect(await linksTableExists(async (_query, params) => { seen.push(params)

 return [{ n: '1' }] }, '"tenant_x"."table_session_tables"')).toBe(true)
    expect(seen).toEqual([{ schema: 'tenant_x', name: 'table_session_tables' }])

    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const cash = new SequelizeCashRepository(STORE)
    const missing = { ...cash, idStore: STORE, transaction: cash.transaction.bind(cash), bind: (transaction: unknown) => {
      const port = cash.bind(transaction)

      return { ...port, table: (name: string) => port.table(name === 'table_session_tables' ? 'missing_links' : name) }
    } }
    const repository = new SequelizeTableSessionRepository(STORE, missing)

    await sandbox.db.connect().transaction(async transaction => {
      const tx = repository.bind(transaction)

      expect(await tx.findActiveLink(T4)).toBeNull()
      expect(await tx.listLinks(['any'])).toEqual([])
      await tx.closeLinks('any', new Date().toISOString())
      await tx.moveLinks('any', 'other')
    })
    await expect(sandbox.db.connect().transaction(transaction => repository.bind(transaction).insertLink({ linkId: 'l-x', sessionId: 'any', tableId: T5, linkedBy: 'owner-1', linkedAt: new Date().toISOString() })))
      .rejects.toThrow(/missing_links/)
  })

  it('cobrar la cuenta del grupo: consume sus reservas y libera todas sus mesas en la misma transacción', async () => {
    const floor = await service().floor()
    const host = floor.find(entry => entry.table.tableId === T1)!.session!
    const repository = new SequelizeTableSessionRepository(STORE)
    const { events } = await repository.transaction(tx => TableSessionService.settle(tx, {
      storeId: STORE, sessionId: host.session.sessionId, tableId: T1, expectedVersion: host.session.version,
      saleId: 'sale-group-1', saleReference: 'V-G1', saleTotal: '20000', lines: [{ pId: 'p-1', quantity: 2, extras: [] }], actorId: 'cashier',
      currentPrice: async () => '1000000', currentExtraPrice: async () => null
    }))

    expect(events.filter(event => event.type === 'TABLE_UNLINKED').map(event => event.tableId).sort()).toEqual([T2, T4].sort())
    expect(await sql(`SELECT * FROM ${table('table_session_tables')} WHERE "unlinkedAt" IS NULL AND "sessionId"=:id`, { id: host.session.sessionId })).toEqual([])
    // Only the moved line (3 units, on Mesa 5) is still committed.
    expect(await reserved()).toBe(3)
    const after = await service().floor()

    expect([T1, T2, T4, T5].map(id => after.find(entry => entry.table.tableId === id)?.status)).toEqual(['AVAILABLE', 'AVAILABLE', 'AVAILABLE', 'OCCUPIED'])
  })

  it('cancelar libera el grupo y sus reservas', async () => {
    const tab = (await service().floor()).find(entry => entry.table.tableId === T5)!.session!
    const joined = await service().joinTables({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, tableIds: [T4] }, actor)

    await service().cancel({ sessionId: tab.session.sessionId, expectedVersion: joined.session.version, reason: 'prueba' }, actor, { canApprove: true })
    expect(await reserved()).toBe(0)
    const floor = await service().floor()

    expect([T4, T5].map(id => floor.find(entry => entry.table.tableId === id)?.status)).toEqual(['AVAILABLE', 'AVAILABLE'])
  })
})
