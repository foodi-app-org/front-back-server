/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Las reglas que comparten todas las operaciones de una cuenta de mesa, probadas en cada una sobre SQLite real:
 * versión vieja, cuenta de otro empleado, reintento con la misma clave y clave reutilizada con otro contenido.
 * Un rechazo no puede cambiar nada: se compara el estado completo de cuentas, líneas, reservas, uniones y eventos.
 */
const STORE = 'table-operations-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(180_000)

const owner = { id: 'owner-1', storeId: STORE, scope: 'ALL' as const }
const waiter = { id: 'waiter-1', storeId: STORE, scope: 'OWN' as const }
const colleague = { id: 'waiter-2', storeId: STORE, scope: 'OWN' as const }

type Actor = { id: string, storeId: string, scope: 'ALL' | 'OWN' }

describe('Operaciones de la cuenta de mesa (integración SQLite)', () => {
  const service = () => (require('../main/factories/table-sessions.factory') as typeof import('../main/factories/table-sessions.factory')).TableSessionsFactory(STORE)
  const rows = async <T>(sql: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { type: 'SELECT', replacements }) as T[]
  const run = async (sql: string, replacements: Record<string, unknown>) => {
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { replacements })
  }
  const code = async (work: Promise<unknown>) => await work.then(() => 'OK', (e: { code?: string, message?: string }) => e.code ?? String(e.message))
  const snapshot = async () => JSON.stringify([
    await rows('SELECT "sessionId","tableId","status","version","guests","clientId","note","assignedTo","nextOrderNumber","cancelReason" FROM {table_sessions} ORDER BY "sessionId"'),
    await rows('SELECT "itemId","sessionId","orderNumber","quantity","status","unitPriceMinor" FROM {table_session_items} ORDER BY "itemId"'),
    await rows('SELECT "sessionId","itemId","unitId","quantity","releasedQty","consumedQty","status" FROM {inventory_reservations} ORDER BY "itemId","unitId"'),
    await rows('SELECT "sessionId","tableId","unlinkedAt" FROM {table_session_tables} ORDER BY "linkId"'),
    await rows('SELECT "eventId" FROM {table_session_events} ORDER BY "eventId"')
  ])
  let seq = 0
  const table = async (): Promise<string> => {
    const tableId = `cccccccc-0000-4000-8000-${String(++seq).padStart(12, '0')}`
    const now = new Date().toISOString()

    await run('INSERT INTO {store_tables} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,:name,4,\'Salón\',1,:now,:now)', { tableId, name: `Mesa ${seq}`, now })

    return tableId
  }
  const client = async (clState = 1): Promise<string> => {
    const cliId = `dddddddd-0000-4000-8000-${String(++seq).padStart(12, '0')}`

    await sandbox.db.models.Client.schema(sandbox.db.tenant).create({ cliId, idStore: STORE, clientName: 'Ana', clState } as never)

    return cliId
  }
  const tab = async (items = 2, actor: Actor = waiter) => {
    const { session } = await service().open({ tableId: await table() }, actor)

    for (let i = 0; i < items; i++) await service().addItems({ sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 1 }] }, actor)

    return (await service().get(session.sessionId))!
  }
  const linked = async () => {
    const target = await tab()
    const extra = await table()

    await service().joinTables({ sessionId: target.session.sessionId, tableIds: [extra] }, waiter)

    return { view: (await service().get(target.session.sessionId))!, extra }
  }

  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'combo', idStore: STORE, pName: 'Combo', pCode: 'C1', pState: 1, ProPrice: 1000, stock: 500, manageStock: true } as never)
  })
  afterAll(() => sandbox.teardown())

  type Common = { expectedVersion?: number, requestKey?: string }
  type Case = {
    sessionId: string, version: number
    run: (common: Common, actor?: Actor) => Promise<unknown>
    /** Misma operación con otro contenido (no aplica a las que no llevan datos). */
    other?: (common: Common) => Promise<unknown>
  }
  const base = (view: { session: { sessionId: string, version: number } }) => ({ sessionId: view.session.sessionId, version: view.session.version })
  const cases: Array<[string, () => Promise<Case>]> = [
    ['agregar', async () => { const v = await tab(); const { sessionId } = base(v)
      const add = (quantity: number) => (c: Common, a: Actor = waiter) => service().addItems({ sessionId, items: [{ pId: 'combo', quantity }], ...c }, a)

      return { ...base(v), run: add(1), other: add(3) } }],
    ['anular', async () => { const v = await tab(); const { sessionId } = base(v)
      const remove = (index: number) => (c: Common, a: Actor = waiter) => service().voidItem({ sessionId, itemId: v.items[index].itemId, reason: 'Error', ...c }, a)

      return { ...base(v), run: remove(0), other: remove(1) } }],
    ['editar', async () => { const v = await tab(); const { sessionId } = base(v)
      const edit = (note: string) => (c: Common, a: Actor = waiter) => service().update({ sessionId, note, ...c }, a)

      return { ...base(v), run: edit('Terraza'), other: edit('Cumpleaños') } }],
    ['pedir la cuenta', async () => { const v = await tab()

 return { ...base(v), run: (c, a = waiter) => service().requestBill({ ...base(v), ...c }, a) } }],
    ['reabrir', async () => { const v = await tab()

 await service().requestBill({ sessionId: v.session.sessionId }, waiter)

      return { sessionId: v.session.sessionId, version: v.session.version + 1, run: (c, a = waiter) => service().reopen({ sessionId: v.session.sessionId, ...c }, a) } }],
    ['trasladar', async () => { const v = await tab(); const [one, two] = [await table(), await table()]
      const to = (toTableId: string) => (c: Common, a: Actor = waiter) => service().transfer({ sessionId: v.session.sessionId, toTableId, ...c }, a)

      return { ...base(v), run: to(one), other: to(two) } }],
    ['unir', async () => { const v = await tab(); const [one, two] = [await table(), await table()]
      const join = (tableId: string) => (c: Common, a: Actor = waiter) => service().joinTables({ sessionId: v.session.sessionId, tableIds: [tableId], ...c }, a)

      return { ...base(v), run: join(one), other: join(two) } }],
    ['desvincular', async () => { const { view, extra } = await linked(); const more = await table()
      const after = await service().joinTables({ sessionId: view.session.sessionId, tableIds: [more] }, waiter)
      const free = (tableId: string) => (c: Common, a: Actor = waiter) => service().unlinkTable({ sessionId: view.session.sessionId, tableId, ...c }, a)

      return { ...base(after), run: free(extra), other: free(more) } }],
    ['separar', async () => { const v = await tab(3); const to = await table()
      const move = (index: number) => (c: Common, a: Actor = waiter) => service().moveItems({ sessionId: v.session.sessionId, itemIds: [v.items[index].itemId], toTableId: to, ...c }, a)

      return { ...base(v), run: move(0), other: move(1) } }],
    ['actualizar precios', async () => { const v = await tab()

 return { ...base(v), run: (c, a = waiter) => service().reprice({ sessionId: v.session.sessionId, ...c }, a) } }],
    ['cancelar', async () => { const v = await tab()
      const cancel = (reason: string) => (c: Common, a: Actor = waiter) => service().cancel({ sessionId: v.session.sessionId, reason, ...c }, a, { canApprove: true })

      return { ...base(v), run: cancel('Se fue'), other: cancel('Error del mesero') } }],
    ['asignar', async () => { const v = await tab(2, owner)
      const assign = (assignee: string) => (c: Common, a: Actor = owner) => service().assign({ sessionId: v.session.sessionId, assignee, ...c }, a)

      return { ...base(v), run: assign('waiter-8'), other: assign('waiter-9') } }]
  ]

  it.each(cases)('%s con una versión vieja se rechaza sin cambiar nada; con la vigente se aplica', async (_name, prepare) => {
    const { version, run: act } = await prepare()
    const before = await snapshot()

    expect(await code(act({ expectedVersion: version - 1 }))).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await snapshot()).toBe(before)
    expect(await code(act({ expectedVersion: version }))).toBe('OK')
    expect(await snapshot()).not.toBe(before)
  })

  it.each(cases)('%s la cuenta de otro empleado (alcance OWN) se rechaza sin cambiar nada', async (_name, prepare) => {
    const { run: act } = await prepare()
    const before = await snapshot()

    expect(await code(act({}, colleague))).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await snapshot()).toBe(before)
  })

  it.each(cases)('%s: el reintento con la misma clave no aplica otra vez; la clave con otro contenido se rechaza', async (name, prepare) => {
    const { run: act, other } = await prepare()
    const requestKey = `clave-${name.replace(/[^a-z]/g, '')}-1`

    expect(await code(act({ requestKey }))).toBe('OK')
    const applied = await snapshot()

    expect(await code(act({ requestKey }))).toBe('OK')
    expect(await snapshot()).toBe(applied)
    if (other) expect(await code(other({ requestKey }))).toBe('TABLE_SESSION_REQUEST_REUSED')
    expect(await snapshot()).toBe(applied)
  })

  it('abrir con la misma clave en otra mesa, o editar con la clave de reabrir, se rechaza', async () => {
    const [one, two] = [await table(), await table()]
    const { session } = await service().open({ tableId: one, requestKey: 'clave-abrir-01' }, waiter)

    expect((await service().open({ tableId: one, requestKey: 'clave-abrir-01' }, waiter)).session.sessionId).toBe(session.sessionId)
    const v = await tab()

    await service().requestBill({ sessionId: v.session.sessionId }, waiter)
    await service().reopen({ sessionId: v.session.sessionId, requestKey: 'clave-reabrir-9' }, waiter)
    const before = await snapshot()

    expect(await code(service().open({ tableId: two, requestKey: 'clave-abrir-01' }, waiter))).toBe('TABLE_SESSION_REQUEST_REUSED')
    expect(await code(service().update({ sessionId: v.session.sessionId, note: 'x', requestKey: 'clave-reabrir-9' }, waiter))).toBe('TABLE_SESSION_REQUEST_REUSED')
    expect(await snapshot()).toBe(before)
  })

  it('un evento anterior sin huella de contenido se sigue reconociendo como reintento', async () => {
    const v = await tab()

    await service().update({ sessionId: v.session.sessionId, note: 'A', requestKey: 'clave-antigua-1' }, waiter)
    await run('UPDATE {table_session_events} SET "payload"=\'{}\' WHERE "requestKey"=\'clave-antigua-1\'', {})
    const before = await snapshot()

    expect(await code(service().update({ sessionId: v.session.sessionId, note: 'B', requestKey: 'clave-antigua-1' }, waiter))).toBe('OK')
    expect(await snapshot()).toBe(before)
  })

  it('pedir la cuenta y reabrirla: conserva consumos y reservas, admite pedidos y se puede volver a pedir', async () => {
    const v = await tab()
    const id = { sessionId: v.session.sessionId }
    const bill = await service().requestBill(id, waiter)

    expect(bill.session.status).toBe('PAYMENT_PENDING')
    expect(await code(service().requestBill(id, waiter))).toBe('TABLE_SESSION_INVALID_TRANSITION')
    const open = await service().reopen(id, waiter)

    expect(open.session).toMatchObject({ status: 'OPEN', version: bill.session.version + 1 })
    expect([open.items, open.totals]).toEqual([bill.items, bill.totals])
    expect(await code(service().reopen(id, waiter))).toBe('TABLE_SESSION_INVALID_TRANSITION')
    expect((await service().addItems({ ...id, items: [{ pId: 'combo', quantity: 1 }] }, waiter)).totals.itemCount).toBe(3)
    expect((await service().requestBill(id, waiter)).session.status).toBe('PAYMENT_PENDING')
  })

  it('dos personas a la vez reabren la misma cuenta: queda abierta una vez', async () => {
    const v = await tab()
    const { session } = await service().requestBill({ sessionId: v.session.sessionId }, waiter)
    const results = await Promise.all([waiter, owner].map(actor => code(service().reopen({ sessionId: session.sessionId, expectedVersion: session.version }, actor))))

    expect(results.filter(result => result === 'OK')).toHaveLength(1)
    expect((await service().get(session.sessionId))?.session).toMatchObject({ status: 'OPEN', version: session.version + 1 })
  })

  it('una cuenta cancelada no se reabre, no recibe pedidos ni imprime la precuenta', async () => {
    const v = await tab()
    const id = { sessionId: v.session.sessionId }

    await service().cancel({ ...id, reason: 'Se fue' }, waiter, { canApprove: true })
    const before = await snapshot()
    const results = [
      await code(service().reopen(id, waiter)), await code(service().requestBill(id, waiter)), await code(service().reprice(id, waiter)),
      await code(service().addItems({ ...id, items: [{ pId: 'combo', quantity: 1 }] }, waiter)), await code(service().ticket(id.sessionId, 'PRE_BILL', null, waiter))
    ]

    for (const result of results) expect(result).toMatch(/^TABLE_SESSION_/)
    expect(await snapshot()).toBe(before)
    expect(await rows('SELECT "itemId" FROM {inventory_reservations} WHERE "sessionId"=:sessionId AND "status"=\'ACTIVE\'', id)).toEqual([])
  })

  it('cantidades, comensales, textos y clientes no válidos se rechazan sin cambiar la cuenta', async () => {
    const v = await tab()
    const id = { sessionId: v.session.sessionId }
    const [valid, deleted] = [await client(), await client(-1)]
    const before = await snapshot()

    for (const quantity of [0, -1, 1.5, 1001, Number.NaN]) expect(await code(service().addItems({ ...id, items: [{ pId: 'combo', quantity }] }, waiter))).toBe('TABLE_SESSION_INVALID_INPUT')
    for (const guests of [0, -2, 2.5, 100]) expect(await code(service().update({ ...id, guests }, waiter))).toBe('TABLE_SESSION_INVALID_INPUT')
    for (const clientId of [deleted, 'no-existe', 'x'.repeat(37)]) expect(await code(service().update({ ...id, clientId }, waiter))).toBe('TABLE_SESSION_INVALID_INPUT')
    const free = await table()

    expect(await code(service().open({ tableId: free, clientId: deleted }, waiter))).toBe('TABLE_SESSION_INVALID_INPUT')
    expect(await snapshot()).toBe(before)
    expect((await service().update({ ...id, clientId: valid, guests: 99 }, waiter)).session).toMatchObject({ clientId: valid, guests: 99 })
    expect((await service().update({ ...id, clientId: null }, waiter)).session.clientId).toBeNull()
  })

  it('actualizar precios con un producto inactivo se rechaza; si entra un pedido mientras se leen los precios, también', async () => {
    const v = await tab()
    const id = { sessionId: v.session.sessionId }
    const products = sandbox.db.models.Product.schema(sandbox.db.tenant)

    await products.update({ pState: 0 }, { where: { pId: 'combo' } })
    let before = await snapshot()

    expect(await code(service().reprice(id, waiter))).toBe('TABLE_PRODUCT_UNAVAILABLE')
    expect(await snapshot()).toBe(before)
    await products.update({ pState: 1, ProPrice: 1500 }, { where: { pId: 'combo' } })

    // Lee precios, y antes de escribir otro empleado agrega una línea.
    const { TableSessionService } = require('../application/table-sessions.service') as typeof import('../application/table-sessions.service')
    const { SequelizeTableSessionRepository } = require('../infrastructure/repositories/sequelize-table-session.repository') as typeof import('../infrastructure/repositories/sequelize-table-session.repository')
    const { SequelizeSessionCatalog } = require('../infrastructure/catalog/sequelize-session-catalog') as typeof import('../infrastructure/catalog/sequelize-session-catalog')
    const catalog = new SequelizeSessionCatalog(STORE)
    let added = false
    const racing = new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), {
      extras: (...args) => catalog.extras(...args),
      product: async pId => {
        const product = await catalog.product(pId)

        if (!added) { added = true; await service().addItems({ ...id, items: [{ pId: 'combo', quantity: 1 }] }, waiter); before = await snapshot() }

        return product
      }
    }, { publish: () => undefined })

    expect(await code(racing.reprice(id, waiter))).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await snapshot()).toBe(before)

    expect((await service().reprice(id, waiter)).items.map(item => item.unitPriceMinor)).toEqual(['150000', '150000', '150000'])
    await products.update({ ProPrice: 1000 }, { where: { pId: 'combo' } })
    const empty = await tab(0)

    expect((await service().reprice({ sessionId: empty.session.sessionId }, waiter)).totals.consumedMinor).toBe(0n)
  })

  it('la comanda y la precuenta de otro empleado no se imprimen; reimprimir la precuenta no cambia la cuenta', async () => {
    const v = await tab()
    const before = await snapshot()

    for (const [kind, order] of [['KITCHEN_ORDER', 1], ['PRE_BILL', null]] as const) {
      expect(await code(service().ticket(v.session.sessionId, kind, order, colleague))).toBe('TABLE_SESSION_FORBIDDEN')
    }
    const [first, second] = [await service().ticket(v.session.sessionId, 'PRE_BILL', null, waiter), await service().ticket(v.session.sessionId, 'PRE_BILL', null, waiter)]

    expect(second).toEqual(first)
    expect(await snapshot()).toBe(before)
  })

  it('mover líneas a la cuenta de otro empleado o unirla a la propia se rechaza sin cambiar ninguna de las dos', async () => {
    const [mine, theirs] = [await tab(2), await tab(1, colleague)]
    const before = await snapshot()

    expect(await code(service().moveItems({ sessionId: mine.session.sessionId, itemIds: [mine.items[0].itemId], toTableId: theirs.session.tableId }, waiter))).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await code(service().joinTables({ sessionId: mine.session.sessionId, tableIds: [theirs.session.tableId] }, waiter))).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await snapshot()).toBe(before)
  })

  it('separar una unión de dos cuentas: las líneas que llegaron vuelven a su mesa con sus reservas y totales', async () => {
    const [target, source] = [await tab(1), await tab(2)]
    const ids = source.items.map(item => item.itemId)

    await service().joinTables({ sessionId: target.session.sessionId, tableIds: [source.session.tableId] }, waiter)
    await service().unlinkTable({ sessionId: target.session.sessionId, tableId: source.session.tableId }, waiter)
    await service().moveItems({ sessionId: target.session.sessionId, itemIds: ids, toTableId: source.session.tableId }, waiter)
    const back = (await service().floor(owner)).find((entry: { table: { tableId: string } }) => entry.table.tableId === source.session.tableId) as unknown as { session: { session: { sessionId: string } } | null } | undefined
    const [open] = await rows<{ sessionId: string }>('SELECT "sessionId" FROM {table_sessions} WHERE "tableId"=:tableId AND "status"=\'OPEN\'', { tableId: source.session.tableId })

    expect(back).toBeDefined()
    expect((await service().get(open.sessionId))?.totals).toMatchObject({ itemCount: 2, consumedMinor: 200000n })
    expect((await service().get(target.session.sessionId))?.totals).toMatchObject({ itemCount: 1, consumedMinor: 100000n })
    expect((await rows<{ n: number }>('SELECT SUM("quantity") AS "n" FROM {inventory_reservations} WHERE "sessionId"=:sessionId AND "status"=\'ACTIVE\'', open))[0].n).toBe(2)
  })

  describe('catálogo de mesas', () => {
    const manage = () => {
      const { ManageTablesUseCase } = require('../application/use-cases/manage-tables.usecase') as typeof import('../application/use-cases/manage-tables.usecase')
      const { SequelizeTableRepository } = require('../infrastructure/repositories/sequelize.controller.repository') as typeof import('../infrastructure/repositories/sequelize.controller.repository')

      return new ManageTablesUseCase(new SequelizeTableRepository(sandbox.db.tenant))
    }
    const named = async (name: string) => (await rows<{ tableId: string, seats: number }>('SELECT "tableId","seats" FROM {store_tables} WHERE LOWER("tableName")=LOWER(:name)', { name }))

    it('crear la misma mesa a la vez o reintentar la creación deja una sola', async () => {
      const results = await Promise.all(['VIP', 'vip'].map(tableName => code(manage().create([{ tableName, seats: 4 }]))))

      expect(results.sort()).toEqual(['OK', 'TABLE_NAME_TAKEN'])
      expect(await code(manage().create([{ tableName: 'VIP', seats: 4 }, { tableName: 'VIP 2', seats: 4 }]))).toBe('TABLE_NAME_TAKEN')
      expect([(await named('VIP')).length, (await named('VIP 2')).length]).toEqual([1, 0])
    })

    it('dos mesas renombradas a la vez con el mismo nombre: solo una lo toma; cambios de campos distintos se conservan ambos', async () => {
      const [a, b] = await manage().create([{ tableName: 'Patio A', seats: 2 }, { tableName: 'Patio B', seats: 2 }])
      const results = await Promise.all([a, b].map(row => code(manage().update(String(row.tableId), { tableName: 'Jardín' }))))

      expect(results.sort()).toEqual(['OK', 'TABLE_NAME_TAKEN'])
      const [garden] = await named('Jardín')

      await Promise.all([manage().update(garden.tableId, { seats: 8 }), manage().update(garden.tableId, { section: 'Afuera' })])
      expect(await rows('SELECT "tableName","seats","section" FROM {store_tables} WHERE "tableId"=:tableId', garden)).toEqual([{ tableName: 'Jardín', seats: 8, section: 'Afuera' }])
    })
  })
})
