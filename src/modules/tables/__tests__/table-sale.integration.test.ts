/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * The REAL sale use case (RegisterSaleFactory → RegisterSaleUseCase) charging an
 * open table tab with a product and an extra, on a SQLite tenant built by the real
 * migrations: reservations consumed before decrementing, stock decremented once,
 * other tabs still protected, direct sales limited by availability, idempotent
 * retries and full rollback on a mismatch.
 */
const STORE = 'table-sale-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const T1 = '44444444-4444-4444-8444-444444444444'
const T2 = '55555555-5555-4555-8555-555555555555'

describe('Venta real cobrando una cuenta de mesa — integración SQLite', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(sandbox.db.tenant)
  let TableSessionService: typeof import('../application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let SequelizeSessionCatalog: typeof import('../infrastructure/catalog/sequelize-session-catalog').SequelizeSessionCatalog
  let RegisterSaleFactory: typeof import('../../status_order/main/factories/register-sale.factory').RegisterSaleFactory
  let tableSessionSettlement: typeof import('../main/factories/table-sessions.factory').tableSessionSettlement
  let findSettledTableAttendant: typeof import('../main/factories/table-sessions.factory').findSettledTableAttendant
  let settledTableAttendantLoader: typeof import('../main/factories/table-sessions.factory').settledTableAttendantLoader
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const actor = { id: 'owner-1', storeId: STORE }
  const service = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), new SequelizeSessionCatalog(STORE), { publish: () => undefined })
  const stock = async (tableName: string, pk: string, id: string) =>
    Number((await sql<{ stock: number }>(`SELECT "stock" FROM ${table(tableName)} WHERE "${pk}"=:id`, { id }))[0].stock)
  const reserved = async (unitId: string) => Number((await sql<{ r: number | null }>(
    `SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "r" FROM ${table('inventory_reservations')} WHERE "unitId"=:unitId AND "status"='ACTIVE'`, { unitId }))[0].r ?? 0)
  let counter = 0
  const line = (pId: string, quantity: number, extras: Array<{ exPid: string; quantity: number }> = []) => ({
    pId, cantProducts: quantity, refCodePid: `ref-${pId}-${++counter}`, shoppingCartRefCode: `cart-${counter}`, ProPrice: 1000, comments: '', dataOptional: [],
    dataExtra: extras.map(extra => ({ pId, exPid: extra.exPid, exState: 1, extraName: 'Queso', extraPrice: 100, quantity: extra.quantity, newExtraPrice: 100 * extra.quantity }))
  })
  const sell = async (input: ReturnType<typeof line>[], total: number, extra: Record<string, unknown> = {}, pCodeRef = `T-IT-${++counter}`,
    license?: { newSale: string | null; settleOrder: (openedAt: Date) => string | null }) => {
    const tableEvents: unknown[] = []
    const command = { input, pCodeRef, shoppingCartRefCode: `REF-IT-${counter}`, totalProductsPrice: total, change: 0, valueDelivery: 0, tip: 0, ...extra }
    const sale = RegisterSaleFactory({
      idStore: STORE,
      financialEnabled: false,
      cashActor: () => { throw new Error('not used') },
      command: command as never,
      publish: async () => undefined,
      tableSessions: () => tableSessionSettlement(STORE),
      ...(license ? { license } : {}),
      publishTableSale: async event => { tableEvents.push(event) }
    })
    const result = await sale.execute(command as never, { userId: 'owner-1' })

    return { result, tableEvents, pCodeRef }
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../infrastructure/repositories/sequelize-table-session.repository'))
    ;({ SequelizeSessionCatalog } = await import('../infrastructure/catalog/sequelize-session-catalog'))
    ;({ RegisterSaleFactory } = await import('../../status_order/main/factories/register-sale.factory'))
    ;({ tableSessionSettlement, findSettledTableAttendant, settledTableAttendantLoader } = await import('../main/factories/table-sessions.factory'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'combo', idStore: STORE, pName: 'Combo', pCode: 'C1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 12, manageStock: true } as never)
    await models.ProductExtra.schema(sandbox.db.tenant).create({ exPid: 'cheese', pId: 'combo', idStore: STORE, extraName: 'Queso', extraPrice: 100, exState: 1, stock: 5, manageStock: true } as never)
    const now = new Date().toISOString()

    for (const [tableId, name] of [[T1, 'Mesa 1'], [T2, 'Mesa 2']] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name, now })
    }
  })
  afterAll(() => sandbox.teardown())

  it('flujo completo: cuenta con extra, otra mesa protegida, venta directa limitada, cobro, reintento y rechazo', async () => {
    // Mesa 1: 3 combos + 2 quesos. Mesa 2: 7 combos. Comprometido: 10 combos, 2 quesos.
    const tab1 = (await service().open({ tableId: T1, guests: 2 }, actor)).session

    await service().addItems({ sessionId: tab1.sessionId, items: [{ pId: 'combo', quantity: 3, extras: [{ exPid: 'cheese', quantity: 2 }] }] }, actor)
    const tab2 = (await service().open({ tableId: T2 }, actor)).session

    await service().addItems({ sessionId: tab2.sessionId, items: [{ pId: 'combo', quantity: 7 }] }, actor)
    expect(await reserved('combo')).toBe(10)
    expect(await reserved('cheese')).toBe(2)

    // Venta directa: solo 2 combos disponibles (12 − 10).
    const direct = await sell([line('combo', 3)], 3000)

    expect(direct.result.success).toBe(false)
    expect(direct.result.errors?.[0]).toMatchObject({ type: 'stock.insufficient', context: { value: 3, limit: 2, reserved: 10, onHand: 12 } })
    expect(await stock('product_models', 'pId', 'combo')).toBe(12)

    // Cobrar la Mesa 1 con la venta real.
    await service().assign({ sessionId: tab1.sessionId, assignee: 'table-attendant' }, actor)
    // Un carrito que arrastra además un pedido en espera no cobra ninguna de las dos cuentas.
    const both = await sell([line('combo', 3, [{ exPid: 'cheese', quantity: 2 }])], 3200, { tableId: T1, tableSessionId: tab1.sessionId, pendingSaleId: 'order_other_0001' })

    expect(both.result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'sale.accounts.conflict' })] })
    expect([await stock('product_models', 'pId', 'combo'), await reserved('combo'), await reserved('cheese')]).toEqual([12, 10, 2])
    expect((await sql<{ status: string }>(`SELECT "status" FROM ${table('table_sessions')} WHERE "sessionId"=:s`, { s: tab1.sessionId }))[0].status).toBe('OPEN')
    const charged = await sell([line('combo', 3, [{ exPid: 'cheese', quantity: 2 }])], 3200, { tableId: T1, tableSessionId: tab1.sessionId })

    expect(charged.result).toMatchObject({ success: true })
    expect(await stock('product_models', 'pId', 'combo')).toBe(9)
    expect(await stock('products_extras', 'exPid', 'cheese')).toBe(3)
    // La Mesa 2 sigue protegida: 7 comprometidos, 2 disponibles.
    expect(await reserved('combo')).toBe(7)
    expect(await reserved('cheese')).toBe(0)
    const [closed] = await sql<{ status: string; saleReference: string }>(`SELECT "status","saleReference" FROM ${table('table_sessions')} WHERE "sessionId"=:s`, { s: tab1.sessionId })

    expect(closed).toMatchObject({ status: 'CLOSED', saleReference: charged.pCodeRef })
    expect(await findSettledTableAttendant(STORE, tab1.sessionId, charged.pCodeRef)).toBe('table-attendant')
    expect(await findSettledTableAttendant(STORE, tab1.sessionId, 'other-sale')).toBeNull()
    const load = settledTableAttendantLoader(STORE)

    expect(await Promise.all([load(tab1.sessionId, charged.pCodeRef), load(tab1.sessionId, 'other-sale'), load('missing-session', charged.pCodeRef)]))
      .toEqual(['table-attendant', null, null])
    const { SequelizeEmployeeModel } = await import('../../employees/infrastructure/db/sequelize/models/sequelize-employee.model')
    const member = await SequelizeEmployeeModel.schema(sandbox.db.tenant).create({
      idStore: STORE, idUser: 'table-attendant', name: 'María Díaz'
    })
    const { orderResolvers } = await import('../../status_order/interfaces/graphql/resolvers/order.resolver')
    const sale = { idStore: STORE, pCodeRef: charged.pCodeRef, tableSessionId: tab1.sessionId }
    const resolveAttendant = orderResolvers.Type.StoreOrders.saleAttendant
    const context = {
      restaurant: STORE,
      access: { idStore: STORE, permissions: { orders: ['read'], employees: ['read'] } }
    } as unknown as Parameters<typeof resolveAttendant>[2]

    expect(await resolveAttendant(sale, null, context)).toEqual({ employeeId: member.eId, name: 'María Díaz', role: 'EMPLOYEE' })
    // Sin employees.read se conserva el nombre, pero no el perfil.
    expect(await resolveAttendant(sale, null, { ...context, access: { ...context.access!, permissions: { orders: ['read'] } } }))
      .toEqual({ employeeId: null, name: 'María Díaz', role: 'EMPLOYEE' })
    // Sin orders.read no hay atribución.
    expect(await resolveAttendant(sale, null, { ...context, access: { ...context.access!, permissions: { employees: ['read'] } } })).toBeNull()
    // Un empleado dado de baja conserva el nombre en el histórico, sin perfil abrible (contexto nuevo: no hay caché).
    await SequelizeEmployeeModel.schema(sandbox.db.tenant).update({ eState: 0 }, { where: { eId: member.eId } })
    expect(await resolveAttendant(sale, null, { ...context })).toEqual({ employeeId: null, name: 'María Díaz', role: 'EMPLOYEE' })
    expect(await resolveAttendant({ ...sale, idStore: 'otra-tienda' }, null, context)).toBeNull()
    // El dueño de la tienda no es empleado: se atribuye como SUPERADMIN, sin perfil.
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Store.schema('public').update({ id: 'owner-attendant' } as never, { where: { idStore: STORE } })
    const { findAttendantIdentity } = await import('../../payments/interfaces/graphql/resolvers/payment-actor.resolver')

    expect(await findAttendantIdentity(STORE, 'owner-attendant', { ...context })).toMatchObject({ role: 'SUPERADMIN', profile: null })
    const [saleRow] = await sql<{ tableId: string; tableNameSnapshot: string; tableSessionId: string }>(
      `SELECT "tableId","tableNameSnapshot","tableSessionId" FROM ${(await v()).orders} WHERE "pCodeRef"=:ref`, { ref: charged.pCodeRef })

    expect(saleRow).toMatchObject({ tableId: T1, tableNameSnapshot: 'Mesa 1', tableSessionId: tab1.sessionId })
    expect(charged.tableEvents).toEqual([expect.objectContaining({ tableId: T1, sessionId: tab1.sessionId, sessionEvents: expect.arrayContaining([expect.objectContaining({ type: 'TABLE_SESSION_CLOSED' })]) })])

    // Reintento del mismo cobro: no descuenta dos veces.
    const retry = await sell([line('combo', 3, [{ exPid: 'cheese', quantity: 2 }])], 3200, { tableId: T1, tableSessionId: tab1.sessionId }, charged.pCodeRef)

    expect(retry.result.success).toBe(true)
    expect(await stock('product_models', 'pId', 'combo')).toBe(9)

    // Cobrar la Mesa 2 con otras cantidades: rechazo y rollback total.
    const mismatch = await sell([line('combo', 2)], 2000, { tableId: T2, tableSessionId: tab2.sessionId })

    expect(mismatch.result.success).toBe(false)
    expect(mismatch.result.errors?.[0]).toMatchObject({ type: 'TABLE_SESSION_LINES_MISMATCH' })
    expect(await stock('product_models', 'pId', 'combo')).toBe(9)
    expect(await reserved('combo')).toBe(7)

    // Cobro correcto de la Mesa 2 aunque el disponible sea 2: usa sus 7 apartados.
    const second = await sell([line('combo', 7)], 7000, { tableId: T2, tableSessionId: tab2.sessionId })

    expect(second.result.success).toBe(true)
    expect(await stock('product_models', 'pId', 'combo')).toBe(2)
    expect(await reserved('combo')).toBe(0)
  })

  it('el producto vendido queda con el comercio de la venta aunque el catálogo traiga otro idStore (reembolsable)', async () => {
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'foreign', idStore: 'otro-comercio', pName: 'Importado', pCode: 'F1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 5, manageStock: true } as never)
    const sold = await sell([line('foreign', 1)], 1000)

    expect(sold.result).toMatchObject({ success: true })
    const rows = await sql<{ idStore: string; pCodeRef: string }>(`SELECT "idStore","pCodeRef" FROM ${(await v()).sold} WHERE "pCodeRef"=:ref`, { ref: sold.pCodeRef })

    expect(rows).toEqual([{ idStore: STORE, pCodeRef: sold.pCodeRef }])
  })

  it('2.4: la salida de inventario de producto y complemento apunta a la venta; el kardex anterior queda sin origen', async () => {
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'kardex', idStore: STORE, pName: 'Kardex', pCode: 'K1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 5, manageStock: true } as never)
    await models.ProductExtra.schema(sandbox.db.tenant).create({ exPid: 'kardex-extra', pId: 'kardex', idStore: STORE, extraName: 'Queso', extraPrice: 100, exState: 1, stock: 5, manageStock: true } as never)
    const untouched = await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('stock_history')} WHERE "sourceDocType" IS NOT NULL AND "sourceDocType" <> 'SALE'`)
    const sold = await sell([line('kardex', 2, [{ exPid: 'kardex-extra', quantity: 1 }])], 2100)

    expect(sold.result).toMatchObject({ success: true })
    const rows = await sql<{ pId: string; delta: number; type: string; sourceDocType: string; sourceDocId: string }>(
      `SELECT "pId","delta","type","sourceDocType","sourceDocId" FROM ${table('stock_history')} WHERE "pId" IN ('kardex','kardex-extra') ORDER BY "pId"`)

    expect(rows.map(row => ({ ...row, delta: Number(row.delta) }))).toEqual([
      { pId: 'kardex', delta: -2, type: 'DECREMENT', sourceDocType: 'SALE', sourceDocId: sold.pCodeRef },
      { pId: 'kardex-extra', delta: -1, type: 'DECREMENT', sourceDocType: 'SALE', sourceDocId: sold.pCodeRef }
    ])
    expect(await sql(`SELECT COUNT(*) AS "n" FROM ${table('stock_history')} WHERE "sourceDocType" IS NOT NULL AND "sourceDocType" <> 'SALE'`)).toEqual(untouched)
  })

  it('faltante aprobado: cada cuenta cobra lo que reservó mientras alcance lo físico', async () => {
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'arepa', idStore: STORE, pName: 'Arepa', pCode: 'A1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 9, manageStock: true } as never)
    const [t3, t4] = ['33333333-3333-4333-8333-333333333331', '33333333-3333-4333-8333-333333333332']
    const now = new Date().toISOString()

    for (const tableId of [t3, t4]) await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,:tableId,4,'Salón',1,:now,:now)`, { tableId, now })
    const a = (await service().open({ tableId: t3 }, actor)).session

    await service().addItems({ sessionId: a.sessionId, items: [{ pId: 'arepa', quantity: 4 }] }, actor)
    const b = (await service().open({ tableId: t4 }, actor)).session

    await service().addItems({ sessionId: b.sessionId, items: [{ pId: 'arepa', quantity: 3 }] }, actor)
    const { AdjustInventoryUseCase } = await import('../../stock/application/use-cases/adjust-inventory.usecase')
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')

    await new AdjustInventoryUseCase(STORE, new SequelizeCashRepository(STORE)).execute({ unitType: 'PRODUCT', unitId: 'arepa', targetStock: 5, reason: 'Conteo' }, { id: 'owner-1', canApprove: true })
    // Una venta directa sigue sin poder tomar lo comprometido.
    expect((await sell([line('arepa', 1)], 1000)).result.success).toBe(false)
    expect((await sell([line('arepa', 4)], 4000, { tableId: t3, tableSessionId: a.sessionId })).result).toMatchObject({ success: true })
    expect(await stock('product_models', 'pId', 'arepa')).toBe(1)
    const short = (await sell([line('arepa', 3)], 3000, { tableId: t4, tableSessionId: b.sessionId })).result

    expect(short.success).toBe(false)
    expect(short.errors?.[0]).toMatchObject({ type: 'stock.insufficient', message: expect.stringContaining('Faltan 2'), context: { value: 3, limit: 1 } })
    expect(await stock('product_models', 'pId', 'arepa')).toBe(1)
    expect(await reserved('arepa')).toBe(3)
  })

  it('unificar mesas: una sola venta para el grupo, con todas sus mesas en el ticket, y el grupo queda libre', async () => {
    // Stock: 2 combos libres tras el flujo anterior. Cada mesa pide 1.
    const opened1 = await service().open({ tableId: T1 }, actor)
    const tab1 = (await service().addItems({ sessionId: opened1.session.sessionId, expectedVersion: 1, items: [{ pId: 'combo', quantity: 1 }] }, actor)).session
    const opened2 = await service().open({ tableId: T2 }, actor)
    const tab2 = (await service().addItems({ sessionId: opened2.session.sessionId, expectedVersion: 1, items: [{ pId: 'combo', quantity: 1 }] }, actor)).session

    expect(await reserved('combo')).toBe(2)

    const joined = await service().joinTables({
      sessionId: tab1.sessionId, expectedVersion: tab1.version, tableIds: [T2], expectedVersions: { [tab2.sessionId]: tab2.version }
    }, actor)

    expect(joined.items.filter(item => item.status === 'ACTIVE').map(item => item.quantity)).toEqual([1, 1])
    expect(await reserved('combo')).toBe(2)

    // Una venta directa sobre la mesa unida no se cuela fuera de la cuenta del grupo.
    const direct = await sell([line('combo', 1)], 1000, { tableId: T2 })

    expect(direct.result.success).toBe(false)

    const charged = await sell([line('combo', 1), line('combo', 1)], 2000, { tableId: T1, tableSessionId: tab1.sessionId })

    expect(charged.result).toMatchObject({ success: true })
    expect(await stock('product_models', 'pId', 'combo')).toBe(0)
    expect(await reserved('combo')).toBe(0)
    const [saleRow] = await sql<{ tableId: string; tableNameSnapshot: string }>(
      `SELECT "tableId","tableNameSnapshot" FROM ${(await v()).orders} WHERE "pCodeRef"=:ref`, { ref: charged.pCodeRef })

    expect(saleRow).toEqual({ tableId: T1, tableNameSnapshot: 'Mesa 1 + Mesa 2' })
    const floor = await service().floor()

    expect([T1, T2].map(id => floor.find(entry => entry.table.tableId === id)?.status)).toEqual(['AVAILABLE', 'AVAILABLE'])
    // Los eventos de la venta incluyen la liberación de la mesa unida, con su propia mesa.
    expect(JSON.stringify(charged.tableEvents)).toContain(T2)
  })

  it('licencia: comercio bloqueado cobra la cuenta abierta antes del corte (gracia desde su apertura real) y no una venta directa', async () => {
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'tea', idStore: STORE, pName: 'Té', pCode: 'TE1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 5, manageStock: true } as never)
    const opened = (await service().open({ tableId: T1 }, actor)).session

    await service().addItems({ sessionId: opened.sessionId, items: [{ pId: 'tea', quantity: 1 }] }, actor)
    const seen: Date[] = []
    const license = { newSale: 'Tu suscripción venció', settleOrder: (openedAt: Date) => { seen.push(openedAt)

 return null } }
    const direct = await sell([line('tea', 1)], 1000, {}, undefined, license)

    expect(direct.result.errors).toEqual([expect.objectContaining({ type: 'LICENSE_REQUIRED' })])
    const charged = await sell([line('tea', 1)], 1000, { tableId: T1, tableSessionId: opened.sessionId }, undefined, license)

    expect(charged.result).toMatchObject({ success: true })
    expect(seen).toEqual([new Date(opened.openedAt)])
  })
})
