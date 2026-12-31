/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Edge cases of charging a table tab with the REAL sale use case (SQLite tenant built
 * by the real migrations). Each case states the expected business outcome.
 */
const STORE = 'table-sale-edge-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(180_000)

const TABLES = Array.from({ length: 20 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)

describe('Cobro de mesa — casos límite (integración SQLite)', () => {
  let TableSessionService: typeof import('../application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let SequelizeSessionCatalog: typeof import('../infrastructure/catalog/sequelize-session-catalog').SequelizeSessionCatalog
  let RegisterSaleFactory: typeof import('../../status_order/main/factories/register-sale.factory').RegisterSaleFactory
  let tableSessionSettlement: typeof import('../main/factories/table-sessions.factory').tableSessionSettlement
  let TableSessionError: typeof import('../domain/table-session').TableSessionError
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const actor = { id: 'owner-1', storeId: STORE }
  const service = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), new SequelizeSessionCatalog(STORE), { publish: () => undefined })
  const stock = async (pId: string) => Number((await sql<{ stock: number }>(`SELECT "stock" FROM ${table('product_models')} WHERE "pId"=:pId`, { pId }))[0].stock)
  const sessionStatus = async (sessionId: string) => (await sql<{ status: string }>(`SELECT "status" FROM ${table('table_sessions')} WHERE "sessionId"=:sessionId`, { sessionId }))[0]?.status
  const codeOf = async (promise: Promise<unknown>) => {
    try { await promise

 return 'OK' } catch (error) { if (error instanceof TableSessionError) return error.code; throw error }
  }
  let counter = 0
  const line = (pId: string, quantity: number, price: number, extras: Array<{ exPid: string; quantity: number; price?: number }> = [], extra: Record<string, unknown> = {}) => ({
    pId, cantProducts: quantity, refCodePid: `ref-${pId}-${++counter}`, shoppingCartRefCode: `cart-${counter}`, ProPrice: price, comments: '', dataOptional: [],
    dataExtra: extras.map(e => ({ pId, exPid: e.exPid, exState: 1, extraName: e.exPid, extraPrice: e.price ?? 100, quantity: e.quantity, newExtraPrice: (e.price ?? 100) * e.quantity })),
    ...extra
  })
  const sell = async (input: ReturnType<typeof line>[], total: number, extra: Record<string, unknown> = {}, pCodeRef = `T-EDGE-${++counter}`) => {
    const command = { input, pCodeRef, shoppingCartRefCode: `REF-EDGE-${counter}`, totalProductsPrice: total, change: 0, valueDelivery: 0, tip: 0, ...extra }
    const sale = RegisterSaleFactory({
      idStore: STORE,
      financialEnabled: false,
      cashActor: () => { throw new Error('not used') },
      command: command as never,
      publish: async () => undefined,
      tableSessions: () => tableSessionSettlement(STORE),
      publishTableSale: async () => undefined
    })
    const result = await sale.execute(command as never, { userId: 'owner-1' })

    return { result: result as { success: boolean; message?: string; errors?: Array<{ type?: string; message?: string }> }, pCodeRef }
  }
  let tableIndex = 0
  const openTab = async (items: Array<{ pId: string; quantity: number; extras?: Array<{ exPid: string; quantity: number }> }>) => {
    const tableId = TABLES[tableIndex++]
    const { session } = await service().open({ tableId }, actor)

    if (items.length > 0) await service().addItems({ sessionId: session.sessionId, items }, actor)

    return { tableId, sessionId: session.sessionId }
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../infrastructure/repositories/sequelize-table-session.repository'))
    ;({ SequelizeSessionCatalog } = await import('../infrastructure/catalog/sequelize-session-catalog'))
    ;({ RegisterSaleFactory } = await import('../../status_order/main/factories/register-sale.factory'))
    ;({ tableSessionSettlement } = await import('../main/factories/table-sessions.factory'))
    ;({ TableSessionError } = await import('../domain/table-session'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')
    const products: Array<[string, number, number, boolean]> = [['combo', 1000, 50, true], ['zero', 0, 20, true], ['free-stock', 500, 0, false], ['priced', 2000, 10, true]]

    for (const [pId, price, stockValue, manageStock] of products) {
      await models.Product.schema(sandbox.db.tenant).create({ pId, idStore: STORE, pName: pId, pCode: pId, pState: 1, sTateLogistic: 1, ProPrice: price, stock: stockValue, manageStock } as never)
    }
    await models.ProductExtra.schema(sandbox.db.tenant).create({ exPid: 'cheese', pId: 'combo', idStore: STORE, extraName: 'Queso', extraPrice: 100, exState: 1, stock: 20, manageStock: true } as never)
    const now = new Date().toISOString()

    for (const [index, tableId] of TABLES.entries()) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name: `Mesa ${index + 1}`, now })
    }
  })
  afterAll(() => sandbox.teardown())

  const charge = (tab: { tableId: string; sessionId: string }, input: ReturnType<typeof line>[], total: number) =>
    sell(input, total, { tableId: tab.tableId, tableSessionId: tab.sessionId })

  it('A. productos a $0 en la cuenta: se cobran y la cuenta se cierra', async () => {
    const tab = await openTab([{ pId: 'zero', quantity: 2 }, { pId: 'combo', quantity: 1 }])
    const { result } = await charge(tab, [line('zero', 2, 0), line('combo', 1, 1000)], 1000)

    expect(result.success).toBe(true)
    expect(await sessionStatus(tab.sessionId)).toBe('CLOSED')
  })

  it('N30: tenant con migraciones fallidas → TENANT_SCHEMA_OUTDATED sin tocar la base; tras el reintento exitoso, vende', async () => {
    const runner = await import('../../../shared/infrastructure/db/sequelize/migrations/tenant-runner')
    const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), { parent: { code: '55P03' } })

    await runner.runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: async () => { throw lockTimeout }, retry: false })
    expect(runner.isTenantSchemaOutdated(STORE)).toBe(true)
    const blocked = await sell([line('combo', 1, 1000)], 1000)

    expect(blocked.result).toMatchObject({ success: false, message: runner.TENANT_SCHEMA_OUTDATED })
    await runner.runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: async () => [], retry: false })
    expect(runner.isTenantSchemaOutdated(STORE)).toBe(false)
    const { result } = await sell([line('combo', 1, 1000)], 1000)

    expect(result.success).toBe(true)
  })

  it('B. precio cambiado después de pedir: mensaje claro; tras «Actualizar precios» se cobra', async () => {
    const tab = await openTab([{ pId: 'priced', quantity: 1 }])

    await exec(`UPDATE ${table('product_models')} SET "ProPrice"=2500 WHERE "pId"='priced'`)
    const first = await charge(tab, [line('priced', 1, 2000)], 2000)

    expect(first.result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'TABLE_SESSION_PRICES_CHANGED' })] })
    expect(await sessionStatus(tab.sessionId)).toBe('OPEN')
    const view = await service().get(tab.sessionId)

    await service().reprice({ sessionId: tab.sessionId, expectedVersion: view!.session.version }, actor)
    const second = await charge(tab, [line('priced', 1, 2500)], 2500)

    expect(second.result.success).toBe(true)
    await exec(`UPDATE ${table('product_models')} SET "ProPrice"=2000 WHERE "pId"='priced'`)
  })

  it('B2 (TBL-2). categoría fiscal cambiada después de pedir: mismo trato que el precio; tras «Actualizar precios» se cobra', async () => {
    const tab = await openTab([{ pId: 'priced', quantity: 1 }])
    const [stored] = await sql<{ taxKey: string | null }>(`SELECT "taxKey" FROM ${table('table_session_items')} WHERE "sessionId"=:id`, { id: tab.sessionId })

    expect(stored.taxKey).toBe('|')
    await exec(`UPDATE ${table('product_models')} SET "taxCode"='INC_8' WHERE "pId"='priced'`)
    const first = await charge(tab, [line('priced', 1, 2000)], 2000)

    expect(first.result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'TABLE_SESSION_TAX_CHANGED' })] })
    expect(await sessionStatus(tab.sessionId)).toBe('OPEN')
    const view = await service().get(tab.sessionId)

    await service().reprice({ sessionId: tab.sessionId, expectedVersion: view!.session.version }, actor)
    const [repriced] = await sql<{ taxKey: string | null }>(`SELECT "taxKey" FROM ${table('table_session_items')} WHERE "sessionId"=:id`, { id: tab.sessionId })

    expect(repriced.taxKey).toBe('INC_8|')
    const second = await charge(tab, [line('priced', 1, 2000)], 2000)

    expect(second.result.success).toBe(true)
    await exec(`UPDATE ${table('product_models')} SET "taxCode"=NULL WHERE "pId"='priced'`)
  })

  it('C. producto desactivado después de pedir: mensaje claro (activar o anular la línea)', async () => {
    const tab = await openTab([{ pId: 'combo', quantity: 1 }])

    await exec(`UPDATE ${table('product_models')} SET "pState"=0 WHERE "pId"='combo'`)
    const { result } = await charge(tab, [line('combo', 1, 1000)], 1000)

    await exec(`UPDATE ${table('product_models')} SET "pState"=1 WHERE "pId"='combo'`)
    expect(result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'TABLE_SESSION_PRODUCT_INACTIVE' })] })
    expect(await sessionStatus(tab.sessionId)).toBe('OPEN')
  })

  it('D/E. cuenta cancelada o de otra mesa: rechazo definitivo con su motivo', async () => {
    const cancelled = await openTab([{ pId: 'combo', quantity: 1 }])

    await service().cancel({ sessionId: cancelled.sessionId, reason: 'x' }, actor, { canApprove: true })
    expect((await charge(cancelled, [line('combo', 1, 1000)], 1000)).result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'TABLE_SESSION_NOT_ACTIVE' })] })
    const other = await openTab([{ pId: 'combo', quantity: 1 }])
    const wrong = await sell([line('combo', 1, 1000)], 1000, { tableId: TABLES[19], tableSessionId: other.sessionId })

    expect(wrong.result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'TABLE_SESSION_TABLE_MISMATCH' })] })
  })

  it('H. dos cobros simultáneos de la misma cuenta: uno gana y el stock baja una sola vez', async () => {
    const tab = await openTab([{ pId: 'combo', quantity: 2 }])
    const before = await stock('combo')
    const results = await Promise.all([charge(tab, [line('combo', 2, 1000)], 2000), charge(tab, [line('combo', 2, 1000)], 2000)])

    expect(results.filter(item => item.result.success)).toHaveLength(1)
    expect((await stock('combo')) - before).toBe(-2)
  })

  it('L. venta directa a una mesa con cuenta abierta: se rechaza (cobrar desde la cuenta)', async () => {
    const tab = await openTab([{ pId: 'combo', quantity: 1 }])
    const before = await stock('combo')
    const { result } = await sell([line('combo', 1, 1000)], 1000, { tableId: tab.tableId })

    expect(result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'table.session.open' })] })
    expect(await stock('combo')).toBe(before)
    expect(await sessionStatus(tab.sessionId)).toBe('OPEN')
  })

  it('M. cortesía dentro de una cuenta: se rechaza', async () => {
    const tab = await openTab([{ pId: 'zero', quantity: 1 }])

    expect((await charge(tab, [line('zero', 1, 0, [], { free: true })], 0)).result.success).toBe(false)
  })

  it('N/P. sin control de stock, y mismo producto en dos pedidos con extras: se cobran', async () => {
    const unmanaged = await openTab([{ pId: 'free-stock', quantity: 3 }])

    expect((await charge(unmanaged, [line('free-stock', 3, 500)], 1500)).result.success).toBe(true)
    const twice = await openTab([{ pId: 'combo', quantity: 1, extras: [{ exPid: 'cheese', quantity: 1 }] }])

    await service().addItems({ sessionId: twice.sessionId, items: [{ pId: 'combo', quantity: 2, extras: [{ exPid: 'cheese', quantity: 2 }] }] }, actor)
    expect((await charge(twice, [line('combo', 3, 1000, [{ exPid: 'cheese', quantity: 3 }])], 3300)).result.success).toBe(true)
  })

  it('R/X. trasladada a otra mesa y con la cuenta solicitada: se cobra en la mesa nueva, no en la vieja', async () => {
    const tab = await openTab([{ pId: 'combo', quantity: 1 }])
    const target = TABLES[tableIndex++]
    const view = await service().get(tab.sessionId)

    await service().transfer({ sessionId: tab.sessionId, expectedVersion: view!.session.version, toTableId: target }, actor)
    const moved = await service().get(tab.sessionId)

    await service().requestBill({ sessionId: tab.sessionId, expectedVersion: moved!.session.version }, actor)
    expect((await charge(tab, [line('combo', 1, 1000)], 1000)).result).toMatchObject({ success: false })
    const ok = await charge({ tableId: target, sessionId: tab.sessionId }, [line('combo', 1, 1000)], 1000)

    expect(ok.result.success).toBe(true)
    expect(await sessionStatus(tab.sessionId)).toBe('CLOSED')
  })

  it('G. cuenta sin productos: no se cobra; se puede cancelar sin autorización', async () => {
    const tab = await openTab([{ pId: 'combo', quantity: 1 }])
    const view = await service().get(tab.sessionId)

    await service().voidItem({ sessionId: tab.sessionId, itemId: view!.items[0].itemId, reason: 'error', expectedVersion: view!.session.version }, actor)
    expect(await codeOf(service().cancel({ sessionId: tab.sessionId, reason: 'vacía' }, actor, { canApprove: false }))).toBe('OK')
  })
})
