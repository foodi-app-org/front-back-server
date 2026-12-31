/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Sacar del catálogo un producto sin existencias propias (plato con receta, servicio) que está en cuentas abiertas; y el estado pedido. */
const STORE = 'open-accounts-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

type Answer = { success: boolean, message: string, code?: string, data?: { pState?: number } | null }

describe('Producto en cuentas abiertas y estado pedido — integración SQLite', () => {
  let products: Record<string, (...args: unknown[]) => Promise<Answer>>
  let inventory: { Query: Record<string, (...args: unknown[]) => Promise<Record<string, unknown>>>, Mutation: Record<string, (...args: unknown[]) => Promise<Answer>> }
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const context = (permissions: Record<string, string[]>) => ({ restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } }, access: { idStore: STORE, isOwner: false, permissions } })
  const editor = context({ products: ['update'] })
  const approver = context({ products: ['update'], inventory: ['approve'] })
  const creator = context({ products: ['create'] })
  const state = async (pId = 'pizza') => Number((await query<{ pState: number }>(`SELECT "pState" FROM ${table('product_models')} WHERE "pId"=:pId`, { pId }))[0].pState)
  const now = new Date().toISOString()
  const tab = async (id: string, session = 'OPEN', item = 'ACTIVE', pId = 'pizza') => {
    await query(`INSERT INTO ${table('table_sessions')} ("sessionId","idStore","tableId","status","version","nextOrderNumber","openedBy","openedAt","updatedAt") VALUES (:id,:store,:id,:session,1,2,'w',:now,:now)`, { id, store: STORE, session, now })
    await query(`INSERT INTO ${table('table_session_items')} ("itemId","sessionId","idStore","orderNumber","pId","productName","quantity","unitPriceMinor","lineTotalMinor","extras","optionals","status","addedBy","addedAt")
      VALUES (:id,:id,:store,1,:pId,'Pizza',1,100000,100000,'[]','[]',:item,'w',:now)`, { id, store: STORE, item, now, pId })
  }
  const order = async (id: string, status: string, snapshot: unknown = { products: [{ pId: 'pizza', ProQuantity: 1, dataExtra: [] }] }) => { await query(
    `INSERT INTO ${table('pending_sales')} ("id","idStore","ticket","status","total","snapshot","createdBy","updatedBy","createdAt","updatedAt") VALUES (:id,:store,:id,:status,'0',:snapshot,'w','w',:now,:now)`,
    { id, store: STORE, status, now, snapshot: typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot) }) }
  const impact = async () => await inventory.Query.productDisableImpact({}, { pId: 'pizza' }, editor)

  beforeAll(async () => {
    await sandbox.setup()
    ;({ productResolvers: { Mutation: products } } = await import('../interfaces/graphql/resolvers/products.resolver') as unknown as { productResolvers: { Mutation: typeof products } })
    const module = await import('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver') as unknown as Record<string, typeof inventory>

    inventory = Object.values(module).find(item => typeof item?.Query?.productDisableImpact === 'function') as typeof inventory
  })
  afterAll(async () => { await sandbox.teardown() })
  beforeEach(async () => {
    for (const name of ['stock_history', 'inventory_reservations', 'pending_sales', 'table_session_items', 'table_sessions', 'products_extras', 'product_models']) await query(`DELETE FROM ${table(name)}`)
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'pizza', idStore: STORE, pName: 'Pizza', pCode: 'PIZZA', pState: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
  })

  const routes: Array<[string, (as: unknown) => Promise<Answer>]> = [
    ['disableProductWithInventory', async as => await inventory.Mutation.disableProductWithInventory({}, { input: { pId: 'pizza' } }, as)],
    ['updateStatusProduct', async as => await products.updateStatusProduct({}, { pId: 'pizza', pState: 0 }, as)],
    ['editProductFoods', async as => await products.editProductFoods({}, { input: { pId: 'pizza', pState: 0 } }, as)],
    ['updateProductFoods', async as => await products.updateProductFoods({}, { input: { pId: 'pizza', pState: 0 } }, as)],
    ['updateMultipleProducts', async as => (await products.updateMultipleProducts({}, { input: [{ pId: 'pizza', pState: 0 }] }, as) as unknown as Answer[])[0]]
  ]

  it.each(routes)('%s: sin existencias pero en cuentas abiertas exige autorización y dice dónde está', async (_name, run) => {
    await tab('mesa-1')
    await tab('mesa-2', 'PAYMENT_PENDING')
    await order('espera-1', 'PENDING')
    const denied = await run(editor)

    expect(denied.success).toBe(false)
    expect(denied.message).toContain('«Pizza» está en 2 cuentas abiertas y 1 pedido en espera. Se necesita autorización')
    expect(await state()).toBe(1)
    expect(await run(approver)).toMatchObject({ success: true })
    expect(await state()).toBe(0)
  })

  it('la vista previa cuenta cuentas y pedidos distintos, aunque la cuenta lleve varias líneas', async () => {
    await tab('mesa-1')
    await query(`INSERT INTO ${table('table_session_items')} ("itemId","sessionId","idStore","orderNumber","pId","productName","quantity","unitPriceMinor","lineTotalMinor","extras","optionals","status","addedBy","addedAt")
      VALUES ('otra','mesa-1',:store,2,'pizza','Pizza',1,100000,100000,'[]','[]','ACTIVE','w',:now)`, { store: STORE, now })
    await order('espera-1', 'IN_PROGRESS')
    expect(await impact()).toMatchObject({ openTabs: 1, openOrders: 1, totalReserved: 0, units: [] })
  })

  it('cuentas cerradas, líneas anuladas, pedidos cancelados o ilegibles y otros productos no lo retienen', async () => {
    await tab('cerrada', 'CLOSED')
    await tab('anulada', 'OPEN', 'VOIDED')
    await tab('ajena', 'OPEN', 'ACTIVE', 'otro')
    await order('cancelado', 'CANCELLED')
    await order('roto', 'PENDING', '{"pizza"')
    await order('nota', 'PENDING', { products: [{ pId: 'otro', ProQuantity: 1, dataExtra: [] }], note: 'pizza' })
    expect(await impact()).toMatchObject({ openTabs: 0, openOrders: 0 })
    expect(await products.updateStatusProduct({}, { pId: 'pizza', pState: 0 }, editor)).toMatchObject({ success: true })
    expect(await state()).toBe(0)
  })

  it('cobrar un producto desactivado, borrado o con un complemento eliminado dice cuál es y qué hacer', async () => {
    const { SequelizeSalePricingRepository } = await import('../../status_order/infrastructure/repositories/sequelize-sale-pricing.repository')
    const pricing = new SequelizeSalePricingRepository(STORE)
    const price = async (pId: string, extras: Array<{ exPid: string, quantity: number }> = []) => await sandbox.db.connect().transaction(async (transaction: never) => {
      const product = await pricing.getProduct(pId, transaction)

      await pricing.getExtras(pId, extras, transaction)

      return product.unitPrice
    })

    expect(await price('pizza')).toBe(1000)
    await expect(price('pizza', [{ exPid: 'queso', quantity: 1 }])).rejects.toThrow('Un complemento de esta cuenta está eliminado o ya no pertenece al producto. Restáuralo desde la ficha del producto o quítalo de la cuenta.')
    await expect(price('fantasma')).rejects.toThrow('Un producto de esta cuenta ya no existe en el catálogo. Quítalo de la cuenta para poder cobrar.')
    await query(`UPDATE ${table('product_models')} SET "pState"=0`)
    await expect(price('pizza')).rejects.toThrow('«Pizza» está desactivado y no se puede cobrar. Restáuralo desde Productos eliminados o quítalo de la cuenta.')
  })

  describe('updateProductFoods con pId', () => {
    const send = async (pState: number | undefined, as: unknown = editor) => await products.updateProductFoods({}, { input: { pId: 'pizza', ...(pState === undefined ? {} : { pState }) } }, as)

    it('deja el estado pedido; repetirlo no lo devuelve y no crea otro producto', async () => {
      for (const pState of [0, 0, 1, 1, -1]) {
        expect(await send(pState)).toMatchObject({ success: true })
        expect(await state()).toBe(pState)
      }
      expect(await query(`SELECT "pId" FROM ${table('product_models')}`)).toHaveLength(1)
    })

    it('sin estado solo desactiva: repetir el envío lo deja desactivado', async () => {
      await send(undefined)
      await send(undefined)
      expect(await state()).toBe(0)
    })

    it('restaurar no pide la autorización de desactivar, aunque esté en una cuenta abierta', async () => {
      await query(`UPDATE ${table('product_models')} SET "pState"=0`)
      await tab('mesa-1')
      expect(await send(1)).toMatchObject({ success: true, message: 'Producto restaurado.' })
      expect(await state()).toBe(1)
    })

    it('quien solo crea productos no cambia el estado de uno existente, ni de a uno ni en lote', async () => {
      expect(await send(0, creator)).toMatchObject({ success: false, message: 'No tienes permiso para desactivar productos.' })
      expect((await products.updateMultipleProducts({}, { input: [{ pId: 'pizza', pState: 0 }] }, creator) as unknown as Answer[])[0]).toMatchObject({ success: false })
      expect(await state()).toBe(1)
      await query(`UPDATE ${table('product_models')} SET "pState"=0`)
      expect(await send(1, creator)).toMatchObject({ success: false, message: 'No tienes permiso para restaurar productos.' })
      expect(await state()).toBe(0)
    })
  })

  it('estado cambiado por otra persona: no se toca y dice cuál es; si ya es el pedido, no choca', async () => {
    const set = async (pState: number, expectedState?: number) => await products.updateStatusProduct({}, { pId: 'pizza', pState, expectedState }, editor)

    expect(await set(-1, 1)).toMatchObject({ success: true })
    const restore = await set(1, 0)

    expect(restore).toMatchObject({ success: false })
    expect(restore.message).toContain('ahora está archivado')
    expect(await state()).toBe(-1)
    expect(await set(-1, 0)).toMatchObject({ success: true })
    expect(await set(1, -1)).toMatchObject({ success: true })
    expect(await state()).toBe(1)
  })

  it('el aviso en vivo separa lo apartado por daño de lo que esperan las cuentas', async () => {
    await query(`UPDATE ${table('product_models')} SET "manageStock"=1,"stock"=10`)
    const hold = async (id: string, sourceType: string, quantity: number) => { await query(
      `INSERT INTO ${table('inventory_reservations')} ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt","version")
       VALUES (:id,:store,'PRODUCT','pizza',:sourceType,:id,'s','t',:quantity,0,0,'ACTIVE','w',:now,:now,1)`, { id, store: STORE, sourceType, quantity, now }) }

    await hold('danada', 'LOT_HOLD', 3)
    await hold('mesa', 'TABLE_SESSION_ITEM', 2)
    const relay = await import('../../stock/infrastructure/outbox/inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const { InventoryLedger } = await import('../../stock/infrastructure/reservations/inventory-ledger')

    await relay.settleInventoryFlushes()
    await relay.flushInventoryOutbox(STORE)
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined as never)

    try {
      await new SequelizeCashRepository(STORE).transaction(async tx => { await new InventoryLedger(tx, STORE).enqueue([{ unitType: 'PRODUCT', unitId: 'pizza' }]) })
      await relay.flushInventoryOutbox(STORE)
      const units = publish.mock.calls.flatMap(([event]) => (event as unknown as { payload: { units: unknown[] } }).payload.units)

      expect(units).toEqual([{ unitType: 'PRODUCT', unitId: 'pizza', onHand: 10, reserved: 5, available: 5, shortage: 0, managed: true, blocked: 3, openOrders: 2 }])
    } finally { publish.mockRestore() }
  })
})
