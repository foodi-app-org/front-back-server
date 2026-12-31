/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * A tenant whose "unificar mesas" migration failed (no table_session_tables) still serves the floor:
 * tabs open, transfer, charge and tables deactivate as before; only joining tables fails.
 */
const STORE = 'tables-links-missing-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T3 = '33333333-3333-4333-8333-333333333333'

describe('Mesas sin la tabla de vínculos — integración SQLite', () => {
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const actor = { id: 'waiter-1', storeId: STORE }
  const catalog = { product: async (pId: string) => ({ pId, name: pId, unitPriceMinor: '1000000' }), extras: async () => [] }

  beforeAll(async () => {
    await sandbox.setup()
    const now = new Date().toISOString()

    for (const [tableId, name] of [[T1, 'Mesa 1'], [T2, 'Mesa 2'], [T3, 'Mesa 3']] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name, now })
    }
    await exec(`DROP TABLE ${table('table_session_tables')}`)
  })
  afterAll(() => sandbox.teardown())

  it('abrir, trasladar, ver el salón, cancelar y desactivar siguen funcionando; unir falla', async () => {
    const { TableSessionService } = await import('../application/table-sessions.service')
    const { SequelizeTableSessionRepository } = await import('../infrastructure/repositories/sequelize-table-session.repository')
    const { SequelizeTableRepository } = await import('../infrastructure/repositories/sequelize.controller.repository')
    const service = new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: () => undefined })
    const opened = await service.open({ tableId: T1 }, actor)
    const moved = await service.transfer({ sessionId: opened.session.sessionId, expectedVersion: opened.session.version, toTableId: T2 }, actor)
    const floor = await service.floor()

    expect([T1, T2, T3].map(id => [id, floor.find(entry => entry.table.tableId === id)?.status])).toEqual([[T1, 'AVAILABLE'], [T2, 'OCCUPIED'], [T3, 'AVAILABLE']])
    await expect(service.joinTables({ sessionId: opened.session.sessionId, expectedVersion: moved.session.version, tableIds: [T3] }, actor))
      .rejects.toMatchObject({ code: 'TABLE_GROUPS_UNAVAILABLE', message: 'Unir mesas no está disponible: falta actualizar la base de datos de la tienda.' })
    await service.cancel({ sessionId: opened.session.sessionId, expectedVersion: moved.session.version }, actor, { canApprove: false })
    expect(await new SequelizeTableRepository(sandbox.db.tenant).deactivateIfFree(T3)).toBe('ok')
  })
})
