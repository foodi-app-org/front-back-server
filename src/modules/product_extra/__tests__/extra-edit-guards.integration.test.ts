/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Complementos contra un comercio SQLite real: doble envío, dos equipos con la misma ficha, reintento del alta y baja. */
const STORE = 'extra-edit-it'
const actor = { id: 'owner-extra' }
const sandbox = createTenantSandbox(STORE, actor)
const mockUpdated = jest.fn()

jest.mock('@modules/stock/infrastructure/outbox/inventory-outbox.relay', () => ({
  ...jest.requireActual('@modules/stock/infrastructure/outbox/inventory-outbox.relay'),
  publishCatalogUpdated: (...args: unknown[]) => mockUpdated(...args)
}))

jest.setTimeout(120_000)

type Answer = { success: boolean, message: string, data?: unknown, errors?: Array<{ type?: string }> }

describe('Complementos: edición, alta y baja — integración SQLite', () => {
  let resolvers: Record<string, (...args: unknown[]) => Promise<Answer>>
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
  const extra = async (exPid = 'queso') => (await query(`SELECT "extraName","extraPrice","stock","manageStock","exState" FROM ${table('products_extras')} WHERE "exPid"=:exPid`, { exPid }))[0]
  const kardex = async (id = 'queso') => (await query<{ delta: number, type: string, meta: string }>(`SELECT "delta","type","meta" FROM ${table('stock_history')} WHERE "pId"=:id ORDER BY "createdAt"`, { id }))
    .map(row => ({ delta: Number(row.delta), type: row.type, actorId: JSON.parse(row.meta).actorId }))
  const edit = async (input: Record<string, unknown>) => await resolvers.editExtraProductFoods({}, { exPid: 'queso', ...input }, context())
  const create = async (rows: Array<Record<string, unknown>>) => await resolvers.updateMultipleExtProduct({}, { inputLineItems: { setData: rows } }, context())

  beforeAll(async () => {
    await sandbox.setup()
    const module = await import('../interfaces/graphql/resolvers/product-extra.resolver') as unknown as Record<string, { Mutation?: typeof resolvers }>

    resolvers = Object.values(module).find(item => item?.Mutation?.editExtraProductFoods)?.Mutation as typeof resolvers
  })
  afterAll(async () => { await sandbox.teardown() })
  beforeEach(async () => {
    mockUpdated.mockClear()
    const { models: orm, tenant } = sandbox.db

    for (const name of ['stock_history', 'inventory_reservations', 'pending_sales', 'table_session_items', 'table_sessions', 'products_extras', 'product_models']) await query(`DELETE FROM ${table(name)}`)
    await orm.Product.schema(tenant).create({ pId: 'pizza', idStore: STORE, pName: 'Pizza', pCode: 'PIZZA', pState: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
    await orm.ProductExtra.schema(tenant).create({ exPid: 'queso', idStore: STORE, extraName: 'Queso', extraPrice: 2000, stock: 5, manageStock: true, exState: 1, pId: 'pizza' } as never)
  })

  it('doble envío simultáneo de 5 a 10: entran 5 unidades una sola vez, con quién las registró', async () => {
    const answers = await Promise.all([edit({ stock: 10, expectedStock: 5, manageStock: true }), edit({ stock: 10, expectedStock: 5, manageStock: true })])

    expect(answers.map(answer => answer.success)).toEqual([true, true])
    expect(await extra()).toMatchObject({ stock: 10 })
    expect(await kardex()).toEqual([{ delta: 5, type: 'RESTOCK', actorId: actor.id }])
  })

  it('se vendió una unidad desde la lectura: no entra ninguna y tampoco cambia el precio', async () => {
    await query(`UPDATE ${table('products_extras')} SET "stock"=4 WHERE "exPid"='queso'`)
    const answer = await edit({ stock: 10, expectedStock: 5, extraPrice: 2500, manageStock: true })

    expect(answer).toMatchObject({ success: false, errors: [{ type: 'INVENTORY_STOCK_CHANGED' }] })
    expect(answer.message).toContain('ahora hay 4')
    expect(await extra()).toMatchObject({ stock: 4, extraPrice: 2000 })
    expect(await kardex()).toEqual([])
  })

  it('otro equipo cambió el precio: el segundo guardado no lo pisa', async () => {
    expect(await edit({ extraPrice: 2500, expectedPrice: 2000 })).toMatchObject({ success: true })
    expect(await edit({ extraPrice: 1800, expectedPrice: 2000 })).toMatchObject({ success: false, errors: [{ type: 'EXTRA_CHANGED' }] })
    expect(await extra()).toMatchObject({ extraPrice: 2500, extraName: 'Queso' })
  })

  it('cambiar el precio avisa a las cajas; un rechazo no', async () => {
    await edit({ extraPrice: 2500 })
    expect(mockUpdated.mock.calls).toEqual([[STORE, [{ unitType: 'EXTRA', unitId: 'queso' }]]])
    await edit({ extraPrice: -1 })
    expect(mockUpdated).toHaveBeenCalledTimes(1)
  })

  it.each([{ extraPrice: -1 }, { extraName: '   ' }, { stock: -2 }, { stock: 1.5 }])('rechaza %p sin tocar el complemento', async input => {
    expect(await edit(input)).toMatchObject({ success: false })
    expect(await extra()).toMatchObject({ extraName: 'Queso', extraPrice: 2000, stock: 5 })
  })

  it('apagar el control deja en el kardex quién lo hizo y no cambia unidades', async () => {
    expect(await edit({ manageStock: false })).toMatchObject({ success: true })
    expect(await kardex()).toEqual([{ delta: 0, type: 'ADJUST', actorId: actor.id }])
    expect(await extra()).toMatchObject({ stock: 5 })
  })

  it('repetir el alta con la misma clave no duplica el complemento ni su existencia', async () => {
    const createKey = '11111111-1111-4111-8111-111111111111'
    const row = { createKey, extraName: 'Tocineta', extraPrice: 3000, exState: 1, pId: 'pizza', manageStock: true, stock: 7 }

    expect(await create([row])).toMatchObject({ success: true })
    expect(await create([row])).toMatchObject({ success: true })
    expect((await query(`SELECT "exPid","stock" FROM ${table('products_extras')} WHERE "extraName"='Tocineta'`))).toEqual([{ exPid: createKey, stock: 7 }])
    expect((await kardex(createKey)).map(row => row.delta)).toEqual([7])
  })

  it.each([undefined, null, 2, -1])('eliminar con state %p no reactiva un complemento eliminado', async state => {
    await query(`UPDATE ${table('products_extras')} SET "exState"=0,"stock"=0 WHERE "exPid"='queso'`)
    expect(await resolvers.deleteExtraProduct({}, { id: 'queso', state }, context())).toMatchObject({ success: false })
    expect(await extra()).toMatchObject({ exState: 0 })
  })

  it('no se elimina con existencias', async () => {
    expect(await resolvers.deleteExtraProduct({}, { id: 'queso', state: 1 }, context())).toMatchObject({ success: false })
    expect(await extra()).toMatchObject({ exState: 1, stock: 5 })
  })

  it('eliminar, repetir y restaurar dejan el complemento como estaba', async () => {
    await query(`UPDATE ${table('products_extras')} SET "stock"=0 WHERE "exPid"='queso'`)
    for (const [state, exState] of [[1, 0], [1, 0], [0, 1], [0, 1]]) {
      expect(await resolvers.deleteExtraProduct({}, { id: 'queso', state }, context())).toMatchObject({ success: true })
      expect(await extra()).toMatchObject({ exState, stock: 0, extraPrice: 2000 })
    }
    expect(await kardex()).toEqual([])
  })

  it('eliminar mientras entra una existencia: nunca queda eliminado con unidades', async () => {
    await query(`UPDATE ${table('products_extras')} SET "stock"=0 WHERE "exPid"='queso'`)
    const [removed, restocked] = await Promise.all([
      resolvers.deleteExtraProduct({}, { id: 'queso', state: 1 }, context()), edit({ stock: 4, expectedStock: 0, manageStock: true })
    ])
    const row = await extra()

    expect([removed.success, restocked.success]).toContain(true)
    expect(Number(row.exState) === 0 && Number(row.stock) > 0).toBe(false)
  })

  it.each([{ extraName: '  ' }, { extraPrice: -1 }, { stock: -3 }])('crear con %p no deja ningún complemento', async values => {
    expect(await create([{ extraName: 'Tocineta', extraPrice: 3000, exState: 1, pId: 'pizza', manageStock: true, stock: 0, ...values }])).toMatchObject({ success: false })
    expect(await query(`SELECT "exPid" FROM ${table('products_extras')}`)).toEqual([{ exPid: 'queso' }])
  })

  describe('eliminar un complemento que está en cuentas abiertas', () => {
    const now = new Date().toISOString()
    const as = (permissions: Record<string, string[]>) => ({ ...context(), access: { idStore: STORE, isOwner: false, permissions } })
    const staff = as({ products: ['update', 'delete'] })
    const manager = as({ products: ['update', 'delete'], inventory: ['approve'] })
    const remove = async (who: unknown, confirmOpenAccounts?: boolean) => await resolvers.deleteExtraProduct({}, { id: 'queso', state: 1, confirmOpenAccounts }, who)
    const tab = async (id: string, session = 'OPEN', item = 'ACTIVE', exPid = 'queso') => {
      await query(`INSERT INTO ${table('table_sessions')} ("sessionId","idStore","tableId","status","version","nextOrderNumber","openedBy","openedAt","updatedAt") VALUES (:id,:store,:id,:session,1,2,'w',:now,:now)`, { id, store: STORE, session, now })
      await query(`INSERT INTO ${table('table_session_items')} ("itemId","sessionId","idStore","orderNumber","pId","productName","quantity","unitPriceMinor","lineTotalMinor","extras","optionals","status","addedBy","addedAt")
        VALUES (:id,:id,:store,1,'pizza','Pizza',1,100000,300000,:extras,'[]',:item,'w',:now)`, { id, store: STORE, item, now, extras: JSON.stringify([{ exPid, name: 'Queso', unitPriceMinor: '200000', quantity: 1 }]) })
    }
    const order = async (id: string, status: string) => { await query(
      `INSERT INTO ${table('pending_sales')} ("id","idStore","ticket","status","total","snapshot","createdBy","updatedBy","createdAt","updatedAt") VALUES (:id,:store,:id,:status,'0',:snapshot,'w','w',:now,:now)`,
      { id, store: STORE, status, now, snapshot: JSON.stringify({ products: [{ pId: 'pizza', ProQuantity: 1, dataExtra: [{ exPid: 'queso', quantity: 1, newExtraPrice: 2000, state: true }] }] }) }) }

    // Sin control de inventario no hay reserva: la cuenta es la única señal.
    beforeEach(async () => { await query(`UPDATE ${table('products_extras')} SET "stock"=0,"manageStock"=0 WHERE "exPid"='queso'`) })

    it('dice dónde está; sin permiso no se elimina ni confirmando; con permiso exige confirmar', async () => {
      await tab('mesa-1')
      await tab('mesa-2', 'PAYMENT_PENDING')
      await order('espera-1', 'PENDING')
      for (const confirm of [undefined, true]) {
        const denied = await remove(staff, confirm)

        expect(denied).toMatchObject({ success: false, errors: [{ type: 'EXTRA_IN_OPEN_ACCOUNTS' }] })
        expect(denied.message).toContain('2 cuentas abiertas y 1 pedido en espera')
      }
      const asked = await remove(manager)

      expect(asked).toMatchObject({ success: false, errors: [{ type: 'EXTRA_CONFIRM_OPEN_ACCOUNTS' }] })
      expect(asked.message).toContain('no se podrán cobrar')
      expect(await extra()).toMatchObject({ exState: 1 })
      expect(await remove(manager, true)).toMatchObject({ success: true })
      expect(await extra()).toMatchObject({ exState: 0 })
    })

    it('cuentas cerradas, líneas anuladas, pedidos cancelados y otro complemento no lo impiden', async () => {
      await tab('cerrada', 'CLOSED')
      await tab('anulada', 'OPEN', 'VOIDED')
      await tab('parecido', 'OPEN', 'ACTIVE', 'queso-azul')
      await order('cancelado', 'CANCELLED')
      expect(await remove(staff)).toMatchObject({ success: true })
      expect(await extra()).toMatchObject({ exState: 0 })
    })
  })
})
