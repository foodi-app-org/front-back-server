/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Existencia leída, quién hizo el cambio y cifras que separan lo apartado y lo devuelto. */
const STORE = 'stock-guards-it'
const actor = { id: 'owner-guards' }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

describe('Inventario: existencia esperada, autor y cifras — integración SQLite', () => {
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const access = (permissions: Record<string, string[]> = {}, isOwner = true) => ({ idStore: STORE, isOwner, permissions })
  const context = (who: Record<string, unknown> = access()) => ({ restaurant: STORE, access: who, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
  const stock = () => require('../interfaces/graphql/resolvers/stock.resolver').stockResolvers ?? require('../interfaces/graphql/resolvers/stock.resolver').default
  const inventory = () => require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers
  const onHand = async () => Number((await query<{ stock: number }>(`SELECT "stock" FROM ${table('product_models')} WHERE "pId"='cafe'`))[0].stock)
  const kardex = async () => (await query<{ delta: number, type: string, meta: string }>(`SELECT "delta","type","meta" FROM ${table('stock_history')} WHERE "pId"='cafe' ORDER BY "createdAt"`))
    .map(row => ({ delta: Number(row.delta), type: row.type, actorId: JSON.parse(row.meta).actorId }))
  const movement = async (id: string, delta: number, type: string, at: string, meta: Record<string, unknown> = {}) => await query(
    `INSERT INTO ${table('stock_history')} ("id","pId","delta","type","meta","createdAt","updatedAt") VALUES (:id,'cafe',:delta,:type,:meta,:at,:at)`, { id, delta, type, meta: JSON.stringify(meta), at })
  const reserve = async (id: string, sourceType: string, quantity: number) => await query(
    `INSERT INTO ${table('inventory_reservations')} ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt","version")
     VALUES (:id,:store,'PRODUCT','cafe',:sourceType,:id,:id,'t-1',:quantity,0,0,'ACTIVE','w-1',:now,:now,1)`, { id, store: STORE, sourceType, quantity, now: new Date().toISOString() })
  const restock = async (input: Record<string, unknown>) => await stock().Mutation.restockProduct({}, { input: { pId: 'cafe', ...input } }, context())
  const manage = async (input: Record<string, unknown>) => await stock().Mutation.updateManageStock({}, { input: { pId: 'cafe', ...input } }, context())

  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })
  beforeEach(async () => {
    for (const name of ['inventory_lot_reservations', 'inventory_lot_movements', 'inventory_lots', 'stock_history', 'inventory_reservations', 'product_models']) await query(`DELETE FROM ${table(name)}`).catch(() => undefined)
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'cafe', idStore: STORE, pName: 'Café', pCode: 'CAFE', pState: 1, ProPrice: 1000, stock: 10, manageStock: true } as never)
  })

  it('Existencias por unidades separa lo apartado por daño de lo comprometido en cuentas', async () => {
    await reserve('unidad-mesa', 'TABLE', 2)
    await reserve('unidad-dano', 'LOT_HOLD', 3)
    const { blockedStock, reservedStock, availableStock } = stock().ManagedUnit
    const request = context()
    const read = async (field: typeof blockedStock, kind: string) => await field({ id: 'cafe', kind, stock: 10 }, {}, request)

    expect([await read(reservedStock, 'PRODUCT'), await read(blockedStock, 'PRODUCT'), await read(availableStock, 'PRODUCT')]).toEqual([5, 3, 5])
    expect(await read(blockedStock, 'EXTRA')).toBe(0)
  })

  it('entrada con existencia vieja: no entra nada y dice cuánto hay', async () => {
    await query(`UPDATE ${table('product_models')} SET "stock"=8 WHERE "pId"='cafe'`)
    expect(await restock({ stock: 15, expectedStock: 10 })).toMatchObject({ success: false, code: 'INVENTORY_STOCK_CHANGED', data: { stock: 8 } })
    expect(await onHand()).toBe(8)
    expect(await kardex()).toEqual([])
  })

  it('entrada con la existencia correcta: suma la diferencia y guarda quién fue', async () => {
    expect(await restock({ stock: 15, expectedStock: 10 })).toMatchObject({ success: true })
    expect(await onHand()).toBe(15)
    expect(await kardex()).toEqual([{ delta: 5, type: 'RESTOCK', actorId: actor.id }])
  })

  it.each([-1, 9, 10.5])('objetivo %p (negativo, menor o decimal) no registra ninguna entrada', async target => {
    expect(await restock({ stock: target })).toMatchObject({ success: false })
    expect(await onHand()).toBe(10)
    expect(await kardex()).toEqual([])
  })

  it.each([{ units: 0 }, { units: -3 }, { units: 1.5 }, { units: 2, unitCost: '-1' }])('entrada inválida %p no cambia la existencia', async input => {
    const answer = await inventory().Mutation.registerInventoryEntry(null, { input: { idempotencyKey: 'entry-invalid-01', unitId: 'cafe', origin: 'PRODUCTION', unitCost: null, ...input } }, context())

    expect(answer).toMatchObject({ success: false })
    expect(await onHand()).toBe(10)
    expect(await kardex()).toEqual([])
  })

  it.each([undefined, null])('cambiar el control sin decir el valor (%p) no vacía la existencia', async manageStock => {
    expect(await manage({ manageStock })).toMatchObject({ success: false })
    expect(await onHand()).toBe(10)
    expect(await kardex()).toEqual([])
  })

  it('apagar el control guarda quién lo hizo y encenderlo recupera la existencia', async () => {
    expect(await manage({ manageStock: false })).toMatchObject({ success: true })
    expect(await kardex()).toEqual([{ delta: -10, type: 'ADJUST', actorId: actor.id }])
    expect(await manage({ manageStock: true })).toMatchObject({ success: true })
    expect(await onHand()).toBe(10)
    expect((await kardex()).reduce((sum, row) => sum + row.delta, 0)).toBe(0)
  })

  describe('apartar un lote', () => {
    let lotId: string
    const hold = async (input: Record<string, unknown>, who = access()) => await inventory().Mutation.holdInventoryLot(null, { input: { lotId, reason: 'Golpeado', ...input } }, context(who))
    const blocked = async () => Number((await query<{ blockedQty: number }>(`SELECT "blockedQty" FROM ${table('inventory_lots')} WHERE "id"=:lotId`, { lotId }))[0].blockedQty)

    beforeEach(async () => {
      const entry = await inventory().Mutation.registerInventoryEntry(null, { input: { idempotencyKey: `entry-${Date.now()}-${Math.random()}`, unitId: 'cafe', origin: 'PRODUCTION', units: 5, unitCost: null } }, context())

      expect(entry).toMatchObject({ success: true, message: expect.any(String) })
      lotId = (await query<{ id: string }>(`SELECT "id" FROM ${table('inventory_lots')} WHERE "unitId"='cafe' AND "origin"='PRODUCTION'`))[0].id
    })

    it('dos personas: la segunda, con la cifra vieja, no borra lo que apartó la primera', async () => {
      expect(await hold({ blockedQty: 3, expectedBlocked: 0 })).toMatchObject({ success: true })
      expect(await hold({ blockedQty: 1, expectedBlocked: 0 })).toMatchObject({ success: false, code: 'INVENTORY_LOT_CHANGED', blockedQty: 3 })
      expect(await blocked()).toBe(3)
      expect(await hold({ blockedQty: 3, expectedBlocked: 0 })).toMatchObject({ success: true })
    })

    it('lo que esperan las cuentas abiertas no se aparta sin autorización', async () => {
      await reserve('mesa', 'TABLE_SESSION_ITEM', 14)
      expect(await hold({ blockedQty: 3 }, access({ inventory: ['update'] }, false))).toMatchObject({ success: false, code: 'INVENTORY_LOT_COMMITTED' })
      expect(await blocked()).toBe(0)
      expect(await hold({ blockedQty: 3 }, access({ inventory: ['update', 'approve'] }, false))).toMatchObject({ success: true })
      expect(await blocked()).toBe(3)
    })
  })

  it('lo apartado por daño se informa aparte de lo que esperan los pedidos', async () => {
    await reserve('mesa', 'TABLE_SESSION_ITEM', 2)
    await reserve('dano', 'LOT_HOLD', 3)
    const parent = { pId: 'cafe', stock: 10, manageStock: true }
    const fields = inventory().ProductFood
    const shared = context()

    expect([await fields.reservedStock(parent, {}, shared), await fields.blockedStock(parent, {}, shared), await fields.availableStock(parent, {}, shared)]).toEqual([5, 3, 5])
  })

  it('movimientos por día: el día es el del comercio y lo devuelto no cuenta como entrada', async () => {
    // 02:00 UTC del 11 = 21:00 del 10 en Bogotá.
    await movement('m1', 5, 'RESTOCK', '2026-03-11 02:00:00.000 +00:00')
    await movement('m2', 2, 'RESTOCK', '2026-03-10 15:00:00.000 +00:00', { source: 'SALE_REFUND' })
    await movement('m3', -4, 'DECREMENT', '2026-03-10 16:00:00.000 +00:00')
    await movement('m4', 1, 'RELEASE', '2026-03-11 14:00:00.000 +00:00')
    const days = await stock().Query.getStockMovementsByDay({}, {}, context())

    expect(days).toEqual([
      { date: '2026-03-10', total_in: 5, total_refund: 2, total_out: 4, total_adjustment: 0 },
      { date: '2026-03-11', total_in: 0, total_refund: 1, total_out: 0, total_adjustment: 0 }
    ])
  })

  it('entrada de más: se corrige con un ajuste y quedan los dos movimientos', async () => {
    await restock({ stock: 15, expectedStock: 10 })
    const fixed = await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: 'cafe', targetStock: 10, expectedStock: 15, reason: 'Se registró de más' } }, context())

    expect(fixed).toMatchObject({ success: true })
    expect(await onHand()).toBe(10)
    expect((await kardex()).map(row => [row.delta, row.actorId])).toEqual([[5, actor.id], [-5, actor.id]])
  })

  describe('liberar reservas anómalas', () => {
    const release = async (input: Record<string, unknown>) => await inventory().Mutation.releaseAnomalousCommitments(null, { input: { unitType: 'PRODUCT', unitId: 'cafe', dryRun: false, ...input } }, context())
    const held = async () => await query(`SELECT "status","releasedQty" FROM ${table('inventory_reservations')}`)

    it.each(['', 'x'.repeat(65), 'cafe\' OR 1=1'])('con un producto no válido (%s) no libera nada', async unitId => {
      await reserve('huerfana', 'TABLE_SESSION_ITEM', 3)
      expect(await release({ unitId })).toMatchObject({ success: false, code: 'INVALID_UNIT' })
      expect(await held()).toEqual([{ status: 'ACTIVE', releasedQty: 0 }])
    })

    it('dos personas a la vez: se liberan una sola vez', async () => {
      await reserve('huerfana', 'TABLE_SESSION_ITEM', 3)
      const answers = await Promise.all([release({}), release({})])

      expect(answers.map(answer => answer.released).sort()).toEqual([0, 3])
      expect(await held()).toEqual([{ status: 'RELEASED', releasedQty: 3 }])
      expect(await kardex()).toEqual([{ delta: 0, type: 'ADJUST', actorId: actor.id }])
    })
  })

  it('desactivar conservando la existencia y restaurar por el catálogo: vuelve con las mismas unidades', async () => {
    const state = async () => (await query(`SELECT "pState","stock" FROM ${table('product_models')} WHERE "pId"='cafe'`))[0]

    expect(await inventory().Mutation.disableProductWithInventory(null, { input: { pId: 'cafe', inventory: 'KEEP' } }, context())).toMatchObject({ success: true })
    expect(await state()).toEqual({ pState: 0, stock: 10 })
    const { productResolvers } = require('../../products/interfaces/graphql/resolvers/products.resolver')

    expect(await productResolvers.Mutation.updateStatusProduct({}, { pId: 'cafe', pState: 1 }, context())).toMatchObject({ success: true })
    expect(await state()).toEqual({ pState: 1, stock: 10 })
    expect(await kardex()).toEqual([])
  })
})
