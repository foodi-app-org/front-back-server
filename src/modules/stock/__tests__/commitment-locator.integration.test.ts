/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * "¿Dónde están las unidades en pedidos?" contra un tenant SQLite real (migraciones reales):
 * reservas de mesas y de la lista de espera, acceso por responsable y superadmin.
 */
const STORE = 'locator-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Localizador de unidades comprometidas — integración SQLite', () => {
  let TableSessionService: typeof import('../../tables/application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../../tables/infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let PendingSalesFactory: typeof import('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory
  let LocateCommitmentsUseCase: typeof import('../application/use-cases/locate-commitments.usecase').LocateCommitmentsUseCase
  let CommitmentLocatorError: typeof import('../application/use-cases/locate-commitments.usecase').CommitmentLocatorError
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const catalog = {
    product: async (pId: string) => ({ pId, name: pId, unitPriceMinor: '100000' }),
    extras: async () => []
  }
  const tables = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: () => undefined })
  let tabId = ''
  const ALL = { tables: 'ALL', orders: 'ALL' } as const
  const OWN = { tables: 'OWN', orders: 'OWN' } as const
  const locate = async (userId: string, scopes: { tables: 'ALL' | 'OWN', orders: 'ALL' | 'OWN' } = OWN, unitId = 'combo', isOwner = false) => {
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const cash = new SequelizeCashRepository(STORE)
    const read = (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash)) as never

    return new LocateCommitmentsUseCase(STORE, read).execute({ unitType: 'PRODUCT', unitId }, { userId, scopes, isOwner })
  }
  const bySource = (view: Awaited<ReturnType<typeof locate>>) => ({
    tab: view.entries.find(entry => entry.source === 'TABLE' && entry.anomaly === null),
    waitlist: view.entries.find(entry => entry.source === 'WAITLIST'),
    anomalies: view.entries.filter(entry => entry.anomaly !== null)
  })

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../../tables/application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../../tables/infrastructure/repositories/sequelize-table-session.repository'))
    ;({ PendingSalesFactory } = await import('../../pending_sales/main/factories/pending-sales.factory'))
    ;({ LocateCommitmentsUseCase, CommitmentLocatorError } = await import('../application/use-cases/locate-commitments.usecase'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    await models.Product.schema(sandbox.db.tenant).create({ pId: 'combo', pName: 'Combo', pCode: 'C1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 20, manageStock: true } as never)
    const now = new Date().toISOString()

    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES ('11111111-1111-4111-8111-111111111111','Mesa 1',4,'Salón',1,:now,:now)`, { now })

    // Mesa abierta por waiter-1 con 2 unidades; waiter-2 carga 1 más en la misma cuenta.
    const { session } = await tables().open({ tableId: '11111111-1111-4111-8111-111111111111' }, { id: 'waiter-1', storeId: STORE })

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 2, extras: [] }] }, { id: 'waiter-1', storeId: STORE })
    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 1, extras: [] }] }, { id: 'waiter-2', storeId: STORE })
    // waiter-3 solo carga otro producto (sin control de stock: no reserva) en la misma cuenta.
    await models.Product.schema(sandbox.db.tenant).create({ pId: 'agua', pName: 'Agua', pCode: 'A1', pState: 1, sTateLogistic: 1, ProPrice: 500, stock: 0, manageStock: false } as never)
    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'agua', quantity: 1, extras: [] }] }, { id: 'waiter-3', storeId: STORE })
    // waiter-4 cargó una línea que luego se anuló: ya no maneja la cuenta.
    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'agua', quantity: 1, extras: [] }] }, { id: 'waiter-4', storeId: STORE })
    const [voided] = await sandbox.db.connect().query(`SELECT "itemId" FROM ${table('table_session_items')} WHERE "addedBy"='waiter-4'`) as [Array<{ itemId: string }>, unknown]

    await tables().voidItem({ sessionId: session.sessionId, itemId: voided[0].itemId, reason: 'Error de carga' }, { id: 'waiter-1', storeId: STORE })

    // Pendiente creado por cashier-1 (1 unidad) y luego tomado por cashier-2.
    const pending = PendingSalesFactory(STORE)

    await pending.save({
      id: 'order_loc_0001', ticket: 'ESP-L1', itemCount: 1, total: '1000', itemsSummary: 'Combo', customerName: 'Ana',
      snapshot: JSON.stringify({ products: [{ pId: 'combo', pName: 'Combo', ProQuantity: 1, ProPrice: 1000 }], values: {} })
    }, 'cashier-1')
    await pending.claim('order_loc_0001', 'cashier-2')

    // Ruido que NO debe contarse: misma unidad en otra tienda y una reserva ya liberada en esta.
    const noise = `INSERT INTO ${table('inventory_reservations')}
      ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
       "status","createdBy","createdAt","updatedAt","version")
      VALUES (:id,:store,'PRODUCT','combo','TABLE_SESSION_ITEM',:sourceId,:sessionId,'11111111-1111-4111-8111-111111111111',:quantity,0,0,:status,'waiter-1',:now,:now,1)`

    await exec(noise, { id: 'noise-store', store: 'other-store', sourceId: 'noise-item-1', sessionId: 'noise-session-1', quantity: 7, status: 'ACTIVE', now })
    await exec(noise, { id: 'noise-released', store: STORE, sourceId: 'noise-item-2', sessionId: 'noise-session-2', quantity: 5, status: 'RELEASED', now })

    // Nombres: solo `name`; nunca el email (waiter-2 no tiene nombre).
    await models.User.schema('public').create({ id: 'waiter-1', email: 'waiter-1@test.local', name: ' Mesero Uno ' } as never)
    await models.User.schema('public').create({ id: 'waiter-2', email: 'waiter-2@test.local', name: '' } as never)

    // Anomalías: reserva sin cuenta (huérfana) y reserva activa de una cuenta ya cancelada.
    await exec(noise, { id: 'orphan-1', store: STORE, sourceId: 'orphan-item', sessionId: 'ghost-session', quantity: 2, status: 'ACTIVE', now })
    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES ('22222222-2222-4222-8222-222222222222','Mesa 2',4,'Salón',1,:now,:now)`, { now })
    const closed = await tables().open({ tableId: '22222222-2222-4222-8222-222222222222' }, { id: 'waiter-1', storeId: STORE })

    await tables().cancel({ sessionId: closed.session.sessionId, reason: 'Sin consumo' }, { id: 'waiter-1', storeId: STORE }, { canApprove: true } as never)
    await exec(noise, { id: 'closed-1', store: STORE, sourceId: 'closed-item', sessionId: closed.session.sessionId, quantity: 1, status: 'ACTIVE', now })
    tabId = session.sessionId
  })
  afterAll(() => sandbox.teardown())

  it('dueño (ALL): detalle de todo, anomalías clasificadas y cabecera de existencias sin recortar', async () => {
    const view = await locate('owner-1', ALL, 'combo', true)

    expect(view).toMatchObject({ onHand: 20, reserved: 7, available: 13, managed: true, inconsistent: false, viewerIsSuperAdmin: true, viewerHasFullAccess: true, deniedOutstanding: 0 })
    const { tab, waitlist, anomalies } = bySource(view)

    expect(tab).toMatchObject({ outstanding: 3, access: 'ALLOWED', reason: 'FULL_ACCESS', anomaly: null })
    // Responsable operativo único: quien atiende la cuenta (cargar una línea no lo hace responsable).
    expect(tab?.detail).toMatchObject({ channel: 'POS', createdAt: expect.any(String), updatedAt: expect.any(String) })
    expect(tab?.detail?.handlers).toEqual([{ userId: 'waiter-1', name: 'Mesero Uno' }])
    expect(waitlist?.detail).toMatchObject({ ticket: 'ESP-L1', customerName: 'Ana', status: 'IN_PROGRESS', channel: 'POS', createdAt: expect.any(String), updatedAt: expect.any(String) })
    expect(anomalies.map(entry => [entry.anomaly, entry.outstanding]).sort()).toEqual([['CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS', 1], ['ORPHAN_RESERVATION', 2]])
    // Ruido de otra tienda y reserva liberada no cuentan; keys opacas.
    expect(view.entries.every(entry => !/noise|ghost|order_loc|-/.test(entry.key.split(':')[1]))).toBe(true)
  })

  it('mesero (OWN): ve su mesa; pendiente ajeno y anomalías como resumen sin detalle', async () => {
    const view = await locate('waiter-1')
    const { tab, waitlist, anomalies } = bySource(view)

    expect(tab).toMatchObject({ access: 'ALLOWED', reason: 'HANDLER' })
    expect(waitlist).toMatchObject({ access: 'DENIED', reason: 'OTHER_HANDLER', detail: null, outstanding: 1 })
    expect(anomalies.every(entry => entry.access === 'DENIED' && entry.reason === 'ANOMALY_REVIEW' && entry.detail === null)).toBe(true)
    expect(view).toMatchObject({ viewerHasFullAccess: false, deniedOutstanding: 4 })
  })

  it('cargar una línea en una cuenta ajena no da acceso a la cuenta', async () => {
    expect(bySource(await locate('waiter-2')).tab).toMatchObject({ access: 'DENIED', reason: 'OTHER_HANDLER', detail: null })
    expect(bySource(await locate('waiter-3')).tab).toMatchObject({ access: 'DENIED' })
  })

  it('tables.read_all ve todas las mesas pero no los pendientes ajenos (alcance por vista)', async () => {
    const { tab, waitlist } = bySource(await locate('manager-1', { tables: 'ALL', orders: 'OWN' }))

    expect(tab).toMatchObject({ access: 'ALLOWED', reason: 'FULL_ACCESS' })
    expect(waitlist).toMatchObject({ access: 'DENIED', detail: null })
  })

  it('pendiente: el creador y quien lo tomó lo ven; un tercero no', async () => {
    expect(bySource(await locate('cashier-1')).waitlist).toMatchObject({ access: 'ALLOWED', reason: 'CREATOR' })
    expect(bySource(await locate('cashier-2')).waitlist).toMatchObject({ access: 'ALLOWED', reason: 'HANDLER' })
    expect(bySource(await locate('cashier-3')).waitlist).toMatchObject({ access: 'DENIED', detail: null })
  })

  it('mesas OWN: otro empleado no lee, no opera ni imprime la cuenta (anti-IDOR); el salón la marca restringida', async () => {
    const intruder = { id: 'waiter-2', storeId: STORE, scope: 'OWN' as const }
    const code = async (promise: Promise<unknown>) => { try { await promise

 return 'OK' } catch (error) { return (error as { code?: string }).code } }

    expect(await code(tables().get(tabId, intruder))).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await code(tables().addItems({ sessionId: tabId, items: [{ pId: 'combo', quantity: 1, extras: [] }] }, intruder))).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await code(tables().ticket(tabId, 'PRE_BILL', null, intruder))).toBe('TABLE_SESSION_FORBIDDEN')
    const entry = (await tables().floor(intruder)).find(item => item.table.tableId === '11111111-1111-4111-8111-111111111111')

    expect(entry).toMatchObject({ status: 'OCCUPIED', session: null, restricted: true })
    expect((await tables().floor({ ...intruder, scope: 'ALL' })).find(item => item.table.tableId === '11111111-1111-4111-8111-111111111111')).toMatchObject({ restricted: false })
  })

  it('pendientes OWN: la lista solo trae los propios y no se puede tomar ni cancelar uno ajeno', async () => {
    const stranger = PendingSalesFactory(STORE, { id: 'cashier-3', scope: 'OWN' })

    expect(await stranger.list()).toEqual([])
    await expect(stranger.claim('order_loc_0001', 'cashier-3')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(stranger.setStatus('order_loc_0001', 'CANCELLED', 'cashier-3')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await PendingSalesFactory(STORE, { id: 'cashier-1', scope: 'OWN' }).list()).map(sale => sale.id)).toEqual(['order_loc_0001'])
    expect((await PendingSalesFactory(STORE, { id: 'cashier-3', scope: 'ALL' }).list()).map(sale => sale.id)).toEqual(['order_loc_0001'])
  })

  it('cobro: con alcance OWN no se puede cobrar la cuenta ni el pendiente de otro (rollback, nada se consume)', async () => {
    const { tableSessionSettlement } = await import('../../tables/main/factories/table-sessions.factory')
    const { PendingSalesService } = await import('../../pending_sales/application/pending-sales.service')
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const { PortSessionTx } = await import('../../tables/infrastructure/repositories/sequelize-table-session.repository')
    const before = (await locate('owner-1', ALL)).reserved
    const charge = tableSessionSettlement(STORE, { id: 'waiter-3', scope: 'OWN' })
    // La comprobación de responsable se hace con la cuenta BLOQUEADA (serializa con assignTableSession).
    const lock = jest.spyOn(PortSessionTx.prototype, 'lockSession')

    try {
      await expect(sandbox.db.connect().transaction(tx => charge.consume({ sessionId: tabId, tableId: '11111111-1111-4111-8111-111111111111' }, tx)))
        .rejects.toMatchObject({ code: 'TABLE_SESSION_FORBIDDEN' })
      expect(lock).toHaveBeenCalledWith(tabId)
    } finally {
      lock.mockRestore()
    }
    const repository = new SequelizeCashRepository(STORE)

    await expect(repository.transaction(tx => PendingSalesService.complete(tx, { id: 'order_loc_0001', storeId: STORE, saleReference: 'R-1', actorId: 'cashier-3', scope: 'OWN' })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await locate('owner-1', ALL)).reserved).toBe(before)
  })

  it('asignar la cuenta transfiere la responsabilidad sin tocar reservas; solo el responsable o ALL puede', async () => {
    const before = await locate('owner-1', ALL)

    await expect(tables().assign({ sessionId: tabId, assignee: 'waiter-2' }, { id: 'waiter-3', storeId: STORE, scope: 'OWN' })).rejects.toMatchObject({ code: 'TABLE_SESSION_FORBIDDEN' })
    const outbox = async () => (await sandbox.db.connect().query(`SELECT "payload" FROM ${table('outbox_events')} WHERE "payload" LIKE '%combo%'`) as [unknown[], unknown])[0].length
    const events = await outbox()

    await tables().assign({ sessionId: tabId, assignee: 'waiter-2' }, { id: 'waiter-1', storeId: STORE, scope: 'OWN' })
    // Tiempo real: la asignación no cambia cantidades pero invalida los localizadores abiertos.
    expect(await outbox()).toBe(events + 1)
    expect(bySource(await locate('waiter-2')).tab).toMatchObject({ access: 'ALLOWED', reason: 'HANDLER' })
    expect(bySource(await locate('waiter-1')).tab).toMatchObject({ access: 'DENIED' })
    const after = await locate('owner-1', ALL)

    expect(after.reserved).toBe(before.reserved)
    expect(bySource(after).tab?.detail?.handlers.map(handler => handler.userId)).toEqual(['waiter-2'])
  })

  it('trasladar la cuenta conserva las reservas e invalida los localizadores abiertos (un evento por traslado)', async () => {
    const T1 = '11111111-1111-4111-8111-111111111111'
    const T4 = '44444444-4444-4444-8444-444444444444'
    const now = new Date().toISOString()

    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES (:id,'Mesa 4',4,'Salón',1,:now,:now)`, { id: T4, now })
    const owner = { id: 'owner-1', storeId: STORE, scope: 'ALL' as const }
    const outbox = async () => (await sandbox.db.connect().query(`SELECT "payload" FROM ${table('outbox_events')} WHERE "payload" LIKE '%combo%'`) as [unknown[], unknown])[0].length
    const before = await locate('owner-1', ALL)
    const events = await outbox()

    await tables().transfer({ sessionId: tabId, toTableId: T4 }, owner)
    expect(await outbox()).toBe(events + 1)
    await tables().transfer({ sessionId: tabId, toTableId: T1 }, owner)
    expect(await outbox()).toBe(events + 2)
    expect((await locate('owner-1', ALL)).reserved).toBe(before.reserved)
  })

  it('en tiempo real: liberar el pendiente lo saca de la siguiente consulta', async () => {
    await PendingSalesFactory(STORE).remove('order_loc_0001', 'cashier-2')
    const view = await locate('owner-1', ALL)

    expect(view.entries.some(entry => entry.source === 'WAITLIST')).toBe(false)
    expect(view.reserved).toBe(6)
  })

  it('reservas por encima de las existencias se marcan inconsistentes (sin recortar a 0)', async () => {
    await exec(`UPDATE ${table('product_models')} SET "stock"=2 WHERE "pId"='combo'`)
    expect(await locate('owner-1', ALL)).toMatchObject({ onHand: 2, reserved: 6, available: -4, inconsistent: true })
    await exec(`UPDATE ${table('product_models')} SET "stock"=20 WHERE "pId"='combo'`)
  })

  it('valida el id del producto', async () => {
    await expect(locate('owner-1', ALL, 'x\' OR 1=1 --')).rejects.toBeInstanceOf(CommitmentLocatorError)
  })

  it('liberar anomalías: requiere alcance completo, vista previa sin escribir, solo orígenes anómalos NO vivos, auditado e idempotente', async () => {
    const { ReleaseAnomalousCommitmentsUseCase, ReleaseAnomaliesError } = await import('../application/use-cases/release-anomalous-commitments.usecase')
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const release = (dryRun: boolean | undefined, canRelease = true) => new ReleaseAnomalousCommitmentsUseCase(STORE, new SequelizeCashRepository(STORE))
      .execute({ unitType: 'PRODUCT', unitId: 'combo', dryRun }, { id: 'owner-1', canRelease })
    const count = async (sql: string) => Number(((await sandbox.db.connect().query(sql)) as [Array<{ n: number }>, unknown])[0][0].n)
    const outbox = () => count(`SELECT COUNT(*) AS "n" FROM ${table('outbox_events')} WHERE "payload" LIKE '%combo%'`)
    const kardex = () => count(`SELECT COUNT(*) AS "n" FROM ${table('stock_history')} WHERE "pId"='combo' AND "meta" LIKE '%anomalous-reservations-released%' AND "delta"=0`)
    const status = async (id: string) => ((await sandbox.db.connect().query(`SELECT "status" FROM ${table('inventory_reservations')} WHERE "reservationId"='${id}'`)) as [Array<{ status: string }>, unknown])[0][0]?.status
    const now = new Date().toISOString()
    const reservation = `INSERT INTO ${table('inventory_reservations')}
      ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
       "status","createdBy","createdAt","updatedAt","version")
      VALUES (:id,:store,'PRODUCT',:unitId,'TABLE_SESSION_ITEM',:sourceId,:sessionId,'11111111-1111-4111-8111-111111111111',:quantity,0,0,'ACTIVE','waiter-1',:now,:now,1)`

    // Cuenta VIVA sin responsable identificable (abierta por 'system'): UNKNOWN_OWNER, nunca se libera.
    await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
      VALUES ('55555555-5555-4555-8555-555555555555','Mesa 5',4,'Salón',1,:now,:now)`, { now })
    const system = { id: 'system', storeId: STORE }
    const { session: systemTab } = await tables().open({ tableId: '55555555-5555-4555-8555-555555555555' }, system)

    await tables().addItems({ sessionId: systemTab.sessionId, items: [{ pId: 'combo', quantity: 1, extras: [] }] }, system)
    // Colisión de id: pendiente VIVO 'order_loc_0002' y una reserva huérfana de MESA con el mismo sessionId.
    await PendingSalesFactory(STORE).save({
      id: 'order_loc_0002', ticket: 'ESP-L2', itemCount: 1, total: '1000', itemsSummary: 'Combo', customerName: 'Beto',
      snapshot: JSON.stringify({ products: [{ pId: 'combo', pName: 'Combo', ProQuantity: 1, ProPrice: 1000 }], values: {} })
    }, 'cashier-1')
    await exec(reservation, { id: 'orphan-collision', store: STORE, unitId: 'combo', sourceId: 'collision-item', sessionId: 'order_loc_0002', quantity: 2, now })
    // Pendiente ya COBRADO que dejó su reserva ACTIVE (anomalía de la lista de espera): sí se libera.
    await PendingSalesFactory(STORE).save({
      id: 'order_loc_0003', ticket: 'ESP-L3', itemCount: 1, total: '1000', itemsSummary: 'Combo', customerName: 'Caro',
      snapshot: JSON.stringify({ products: [{ pId: 'combo', pName: 'Combo', ProQuantity: 1, ProPrice: 1000 }], values: {} })
    }, 'cashier-1')
    await exec(`UPDATE ${table('pending_sales')} SET "status"='COMPLETED' WHERE "id"='order_loc_0003'`)
    // Otra unidad retenida por el mismo origen anómalo: liberar 'combo' no la toca.
    await exec(reservation, { id: 'orphan-other-unit', store: STORE, unitId: 'otro', sourceId: 'orphan-other-item', sessionId: 'ghost-session', quantity: 1, now })

    await expect(release(false, false)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(release(false, false)).rejects.toBeInstanceOf(ReleaseAnomaliesError)

    const before = await locate('owner-1', ALL)
    const sum = (entries: typeof before.entries) => entries.reduce((total, entry) => total + entry.outstanding, 0)
    const live = sum(before.entries.filter(entry => entry.anomaly === null))
    const unknownOwner = before.entries.filter(entry => entry.anomaly === 'UNKNOWN_OWNER')
    const releasable = before.entries.filter(entry => entry.anomaly !== null && entry.anomaly !== 'UNKNOWN_OWNER')
    const pendingBefore = before.entries.find(entry => entry.source === 'WAITLIST' && entry.detail?.sessionId === 'order_loc_0002')

    expect(unknownOwner.map(entry => [entry.source, entry.outstanding])).toEqual([['TABLE', 1]])
    expect(pendingBefore).toMatchObject({ anomaly: null, outstanding: 1 })
    expect(releasable.find(entry => entry.source === 'WAITLIST')).toMatchObject({ anomaly: 'COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS', outstanding: 1 })
    // Huérfana 2 + cuenta cancelada 1 + huérfana con id colisionado 2 + pendiente cobrado 1.
    expect(sum(releasable)).toBe(6)
    const expectedOrigins = releasable.map(entry => entry.anomaly).sort()
    // Sin dryRun explícito es solo vista previa: nada se escribe.
    const kardexBefore = await kardex()

    expect(await release(undefined)).toMatchObject({ dryRun: true, released: 6 })
    expect((await locate('owner-1', ALL)).reserved).toBe(before.reserved)
    expect(await kardex()).toBe(kardexBefore)

    const preview = await release(true)

    expect(preview).toMatchObject({ dryRun: true, released: 6 })
    expect(preview.origins.map(origin => origin.anomaly).sort()).toEqual(expectedOrigins)
    expect(preview.origins.some(origin => origin.anomaly === 'UNKNOWN_OWNER')).toBe(false)
    expect((await locate('owner-1', ALL)).reserved).toBe(before.reserved)

    const events = await outbox()
    const done = await release(false)

    expect(done).toMatchObject({ dryRun: false, released: 6 })
    expect(done.origins.some(origin => origin.anomaly === 'UNKNOWN_OWNER')).toBe(false)
    const after = await locate('owner-1', ALL)

    expect(after.reserved).toBe(live + sum(unknownOwner))
    expect(after.reserved).toBe(before.reserved - 6)
    // Lo vivo queda intacto: la cuenta sin responsable, la mesa 1 y el pendiente con id colisionado.
    expect(after.entries.filter(entry => entry.anomaly !== null).map(entry => [entry.anomaly, entry.outstanding])).toEqual([['UNKNOWN_OWNER', 1]])
    expect(bySource(after).tab?.outstanding).toBe(3)
    expect(after.entries.find(entry => entry.source === 'WAITLIST' && entry.detail?.sessionId === 'order_loc_0002')).toMatchObject({ anomaly: null, outstanding: 1 })
    expect(await status('orphan-collision')).toBe('RELEASED')
    expect(await status('orphan-other-unit')).toBe('ACTIVE')
    expect(await count(`SELECT COUNT(*) AS "n" FROM ${table('inventory_reservations')} WHERE "sessionId"='order_loc_0003' AND "status"='ACTIVE'`)).toBe(0)
    expect(await outbox()).toBe(events + 1)
    expect(await kardex()).toBe(kardexBefore + 1)

    // Idempotente: nada más que liberar, sin auditoría ni evento extra.
    expect(await release(false)).toMatchObject({ released: 0, origins: [] })
    expect(await outbox()).toBe(events + 1)
    expect(await kardex()).toBe(kardexBefore + 1)
  })
})
