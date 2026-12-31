/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Edición y cambio de estado de productos contra un comercio SQLite con las migraciones reales: dos equipos con la
 * misma ficha, reglas del catálogo y salida del catálogo con unidades en cuentas abiertas.
 */
const STORE = 'product-edit-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })
const mockUpdated = jest.fn()

jest.mock('@modules/stock/infrastructure/outbox/inventory-outbox.relay', () => ({
  ...jest.requireActual('@modules/stock/infrastructure/outbox/inventory-outbox.relay'),
  publishCatalogUpdated: (...args: unknown[]) => mockUpdated(...args)
}))

jest.setTimeout(120_000)

describe('Productos: edición concurrente, validación y estado — integración SQLite', () => {
  let resolvers: Record<string, (...args: unknown[]) => Promise<{ success: boolean, message: string, data?: { pId?: string, pState?: number } | null, errors?: unknown[] }>>
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const product = async (pId: string) => (await query<Record<string, unknown>>(
    `SELECT "pName","ProPrice","ProDescription","pState","pCode","carProId","minStock","maxStock","stock" FROM ${table('product_models')} WHERE "pId"=:pId`, { pId }))[0]
  const context = (permissions: Record<string, string[]>, isOwner = false) => ({
    restaurant: STORE, User: { id: 'u-1' }, access: { idStore: STORE, isOwner, permissions }
  })
  const owner = context({}, true)
  const editor = context({ products: ['update'] })
  const approver = context({ products: ['update'], inventory: ['approve'] })
  const edit = async (input: Record<string, unknown>, as: unknown = owner) => await resolvers.editProductFoods({}, { input }, as)
  const reserve = async (unitId: string, sourceType = 'TABLE_SESSION_ITEM') => { await query(
    `INSERT INTO ${table('inventory_reservations')} ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt","version")
     VALUES (:id,:store,'PRODUCT',:unitId,:sourceType,:id,'s-1','t-1',2,0,0,'ACTIVE','w-1',:now,:now,1)`,
    { id: `res-${unitId}`, store: STORE, unitId, sourceType, now: new Date().toISOString() }) }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ productResolvers: { Mutation: resolvers } } = await import('../interfaces/graphql/resolvers/products.resolver') as unknown as { productResolvers: { Mutation: typeof resolvers } })
  })
  afterAll(async () => { await sandbox.teardown() })
  beforeEach(async () => {
    mockUpdated.mockClear()
    const { models: orm, tenant } = sandbox.db

    for (const name of ['stock_history', 'inventory_reservations', 'products_extras', 'product_availables', 'product_models', 'category_products', 'tags_products']) await query(`DELETE FROM ${table(name)}`)
    await orm.CategoryProduct.schema(tenant).create({ carProId: 'cat-1', pName: 'Bebidas', idStore: STORE, pState: 1 } as never)
    await orm.CategoryProduct.schema(tenant).create({ carProId: 'cat-2', pName: 'Panes', idStore: STORE, pState: 1 } as never)
    await orm.CategoryProduct.schema(tenant).create({ carProId: 'cat-vieja', pName: 'Navidad', idStore: STORE, pState: 0 } as never)
    const create = async (pId: string, values: Record<string, unknown> = {}) => await orm.Product.schema(tenant).create({
      pId, idStore: STORE, pName: pId, pCode: `SKU-${pId.toUpperCase()}`, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 10, manageStock: true, minStock: 2, maxStock: 20, ProDescription: 'vieja', ProBarCode: `77${pId}`, ...values
    } as never)

    await create('cafe')
    await create('pan')
  })

  describe('dos equipos con la misma ficha', () => {
    it('B guarda la ficha vieja: no devuelve el precio que subió A y la descripción tampoco se guarda', async () => {
      expect(await edit({ pId: 'cafe', ProPrice: 1500, expected: { ProPrice: 1000 } })).toMatchObject({ success: true })
      const second = await edit({ pId: 'cafe', ProPrice: 1000.5, ProDescription: 'nueva', expected: { ProPrice: 1000, ProDescription: 'vieja' } })

      expect(second).toMatchObject({ success: false, code: 'PRODUCT_CHANGED' })
      expect(second.message).toContain('el precio (ahora $ 1.500)')
      expect(await product('cafe')).toMatchObject({ ProPrice: 1500, ProDescription: 'vieja' })
    })

    it('cambiar campos distintos no choca: quedan los dos cambios', async () => {
      await edit({ pId: 'cafe', ProPrice: 1500, expected: { ProPrice: 1000 } })
      expect(await edit({ pId: 'cafe', ProDescription: 'nueva', expected: { ProDescription: 'vieja' } })).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ ProPrice: 1500, ProDescription: 'nueva' })
    })

    it('una venta entre la lectura y el guardado no impide editar', async () => {
      await query(`UPDATE ${table('product_models')} SET "stock"=9,"updatedAt"=:now WHERE "pId"='cafe'`, { now: new Date(Date.now() + 60_000).toISOString() })
      expect(await edit({ pId: 'cafe', ProPrice: 1200, expected: { ProPrice: 1000 } })).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ ProPrice: 1200, stock: 9 })
    })

    it('repetir el mismo envío deja lo mismo y responde bien', async () => {
      const input = { pId: 'cafe', ProPrice: 1500, expected: { ProPrice: 1000 } }

      expect(await edit(input)).toMatchObject({ success: true })
      expect(await edit(input)).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ ProPrice: 1500 })
    })

    it('dos ediciones simultáneas del mismo precio: una guarda y la otra se rechaza', async () => {
      const results = await Promise.all([1500, 1700].map(async ProPrice => await edit({ pId: 'cafe', ProPrice, expected: { ProPrice: 1000 } })))

      expect(results.map(result => result.success).sort()).toEqual([false, true])
      expect((await product('cafe')).ProPrice).toBe(results[0].success ? 1500 : 1700)
    })

    it('un cliente anterior, sin valores leídos, sigue guardando', async () => {
      await edit({ pId: 'cafe', ProPrice: 1500 })
      expect(await edit({ pId: 'cafe', ProPrice: 1300 })).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ ProPrice: 1300 })
    })
  })

  describe('reglas del catálogo', () => {
    it.each([
      [{ pName: '   ' }, /nombre es obligatorio/],
      [{ carProId: 'no-existe' }, /categoría elegida ya no existe/],
      [{ carProId: 'cat-vieja' }, /está desactivada/],
      [{ pCode: ' sku-pan ' }, /Ya existe un producto con este SKU/],
      [{ ProBarCode: '77pan' }, /código de barras/],
      [{ minStock: 21 }, /al menos 21/],
      [{ maxStock: 1 }, /al menos 2/],
      [{ ProPrice: -1 }, /precio es menor/]
    ])('editar con %j se rechaza y no cambia nada', async (values, message) => {
      const before = await product('cafe')
      const result = await edit({ pId: 'cafe', ...values })

      expect(result.success).toBe(false)
      expect(result.message).toMatch(message)
      expect(await product('cafe')).toEqual(before)
    })

    it('quitar el máximo permite subir el mínimo', async () => {
      expect(await edit({ pId: 'cafe', minStock: 50, maxStock: null })).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ minStock: 50, maxStock: null })
    })

    it.each([
      [{ ProPrice: 1 }],
      [{ pName: '  ', ProPrice: 1 }],
      [{ pName: 'Té', ProPrice: 1, carProId: 'no-existe' }],
      [{ pName: 'Té', ProPrice: 1, carProId: 'cat-vieja' }],
      [{ pName: 'Té', ProPrice: 1, minStock: 5, maxStock: 4 }],
      [{ pName: 'Té', ProPrice: 1, pCode: 'sku-pan' }],
      [{ pName: 'Té', ProPrice: 1, ProBarCode: '77pan' }]
    ])('crear con %j no deja producto', async input => {
      expect(await resolvers.updateProductFoods({}, { input }, owner)).toMatchObject({ success: false })
      const rows = await resolvers.updateMultipleProducts({}, { input: [input] }, owner) as unknown as Array<{ success: boolean }>

      expect(rows.map(row => row.success)).toEqual([false])
      expect(await query(`SELECT "pId" FROM ${table('product_models')} ORDER BY "pId"`)).toEqual([{ pId: 'cafe' }, { pId: 'pan' }])
    })

    it('crear con datos correctos guarda los límites y la entrada inicial', async () => {
      const result = await resolvers.updateProductFoods({}, { input: { pName: ' Té ', ProPrice: 2500, carProId: 'cat-1', stock: 4, minStock: 1, maxStock: 9 } }, owner)

      expect(result.success).toBe(true)
      const pId = String(result.data?.pId)

      expect(await product(pId)).toMatchObject({ pName: 'Té', ProPrice: 2500, minStock: 1, maxStock: 9, stock: 4, pState: 1 })
      expect(await query(`SELECT "delta","type" FROM ${table('stock_history')} WHERE "pId"=:pId`, { pId })).toEqual([{ delta: 4, type: 'RESTOCK' }])
    })
  })

  describe('sacar del catálogo con unidades en una cuenta abierta', () => {
    const routes: Array<[string, (as: unknown) => Promise<{ success: boolean, message: string }>, number]> = [
      ['updateStatusProduct a 0', async as => await resolvers.updateStatusProduct({}, { pId: 'cafe', pState: 0 }, as), 0],
      ['updateStatusProduct a -1', async as => await resolvers.updateStatusProduct({}, { pId: 'cafe', pState: -1 }, as), -1],
      ['editProductFoods con pState', async as => await edit({ pId: 'cafe', pState: 0 }, as), 0],
      ['updateProductFoods con pId', async as => await resolvers.updateProductFoods({}, { input: { pId: 'cafe' } }, as), 0],
      ['updateMultipleProducts con pId', async as => (await resolvers.updateMultipleProducts({}, { input: [{ pId: 'cafe' }] }, as) as unknown as Array<{ success: boolean, message: string }>)[0], 0]
    ]

    it.each(routes)('%s: exige inventory.approve; con el permiso cambia el estado y conserva la existencia', async (_name, run, state) => {
      await reserve('cafe')
      const denied = await run(editor)

      expect(denied.success).toBe(false)
      expect(denied.message).toMatch(/2 unidades comprometidas.*Se necesita autorización/)
      expect(await product('cafe')).toMatchObject({ pState: 1, stock: 10 })

      expect(await run(approver)).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ pState: state, stock: 10 })
      expect(await query(`SELECT "id" FROM ${table('stock_history')}`)).toEqual([])
    })

    it.each(routes)('%s: sin cuentas basta el permiso de productos, aunque haya unidades apartadas por daño', async (_name, run, state) => {
      await reserve('cafe', 'LOT_HOLD')
      expect(await run(editor)).toMatchObject({ success: true })
      expect(await product('cafe')).toMatchObject({ pState: state })
    })

    it('quien solo crea productos no desactiva uno existente', async () => {
      const result = await resolvers.updateProductFoods({}, { input: { pId: 'cafe' } }, context({ products: ['create'] }))

      expect(result).toMatchObject({ success: false, message: 'No tienes permiso para desactivar productos.' })
      expect(await product('cafe')).toMatchObject({ pState: 1 })
    })
  })

  describe('updateStatusProduct', () => {
    const status = async (pState: unknown, pId = 'cafe') => await resolvers.updateStatusProduct({}, { pId, pState }, editor)

    it('desactivar, repetir, archivar y restaurar dejan el estado pedido', async () => {
      for (const pState of [0, 0, -1, 1]) {
        expect(await status(pState)).toMatchObject({ success: true })
        expect(await product('cafe')).toMatchObject({ pState, stock: 10 })
      }
    })

    it('un estado inválido o un producto inexistente no cambia nada', async () => {
      for (const pState of [2, 0.5, '0', null]) expect(await status(pState)).toMatchObject({ success: false })
      expect(await status(0, 'no-existe')).toMatchObject({ success: false })
      expect(await product('cafe')).toMatchObject({ pState: 1 })
    })
  })

  describe('updateProductCategory', () => {
    const move = async (carProId: string) => await resolvers.updateProductCategory({}, { pId: 'cafe', carProId }, owner)

    it('mueve, repite y devuelve a la anterior; cada cambio avisa a las cajas', async () => {
      for (const carProId of ['cat-1', 'cat-1', 'cat-2', 'cat-1']) {
        expect(await move(carProId)).toMatchObject({ success: true })
        expect(await product('cafe')).toMatchObject({ carProId })
      }
      expect(mockUpdated.mock.calls).toEqual(Array(4).fill([STORE, [{ unitType: 'PRODUCT', unitId: 'cafe' }]]))
    })

    it.each(['no-existe', 'cat-vieja'])('categoría %s: se rechaza, el producto queda igual y no se avisa', async carProId => {
      await move('cat-1')
      mockUpdated.mockClear()
      expect(await move(carProId)).toMatchObject({ success: false, message: 'La categoría elegida ya no existe o está desactivada. Elige otra.' })
      expect(await product('cafe')).toMatchObject({ carProId: 'cat-1' })
      expect(mockUpdated).not.toHaveBeenCalled()
    })
  })

  it('dos personas cambian el estado a la vez: queda uno de los dos y la existencia intacta', async () => {
    const answers = await Promise.all([0, -1].map(async pState => await resolvers.updateStatusProduct({}, { pId: 'cafe', pState }, owner)))

    expect(answers.map(answer => answer.success)).toEqual([true, true])
    const row = await product('cafe')

    expect([0, -1]).toContain(row.pState)
    expect(row.stock).toBe(10)
    expect(await query(`SELECT "id" FROM ${table('stock_history')}`)).toEqual([])
  })

  describe('alta de varios productos en un envío', () => {
    const many = async (input: Array<Record<string, unknown>>) => await resolvers.updateMultipleProducts({}, { input }, owner) as unknown as Array<{ success: boolean, message: string, data?: { pId: string } | null }>
    const rows = [
      { createKey: '22222222-2222-4222-8222-222222222221', pName: 'Té', ProPrice: 2500, pCode: 'TE-1', stock: 3, manageStock: true },
      { createKey: '22222222-2222-4222-8222-222222222222', pName: 'Jugo', ProPrice: 4000, pCode: 'JU-1', stock: 0, manageStock: true }
    ]
    const saved = async () => await query(`SELECT "pName","ProPrice","stock","pState" FROM ${table('product_models')} WHERE "pId" NOT IN ('cafe','pan') ORDER BY "pName"`)

    it('crea cada fila con su precio y existencia; repetir el envío no duplica; se desactivan una por una', async () => {
      const expected = [{ pName: 'Jugo', ProPrice: 4000, stock: 0, pState: 1 }, { pName: 'Té', ProPrice: 2500, stock: 3, pState: 1 }]

      expect((await many(rows)).map(row => row.success)).toEqual([true, true])
      expect(await saved()).toEqual(expected)
      expect((await many(rows)).map(row => row.success)).toEqual([true, true])
      expect(await saved()).toEqual(expected)
      expect(await query(`SELECT "delta" FROM ${table('stock_history')}`)).toEqual([{ delta: 3 }])
      for (const row of rows) expect(await resolvers.updateStatusProduct({}, { pId: row.createKey, pState: -1 }, owner)).toMatchObject({ success: true })
      expect((await saved()).map(row => row.pState)).toEqual([-1, -1])
    })

    it('si otra persona ya usó un código, solo falla esa fila', async () => {
      const answers = await many([{ ...rows[0], pCode: 'SKU-PAN' }, rows[1]])

      expect(answers.map(row => row.success)).toEqual([false, true])
      expect(answers[0].message).toMatch(/SKU/)
      expect((await saved()).map(row => row.pName)).toEqual(['Jugo'])
    })
  })

  describe('registerTagToProduct', () => {
    const tag = async (tgId: string, pId = 'cafe') => await resolvers.registerTagToProduct({}, { pId, tgId }, owner)
    const saved = async () => (await query<{ tgId: string | null }>(`SELECT "tgId" FROM ${table('product_models')} WHERE "pId"='cafe'`))[0].tgId

    beforeEach(async () => {
      for (const tgId of ['t-1', 't-2']) await sandbox.db.models.TagProduct.schema(sandbox.db.tenant).create({ tgId, nameTag: tgId, idStore: STORE, state: 1 } as never)
    })

    it('asocia, repetir deja lo mismo y otra etiqueta la reemplaza', async () => {
      for (const tgId of ['t-1', 't-1', 't-2']) {
        expect(await tag(tgId)).toMatchObject({ success: true })
        expect(await saved()).toBe(tgId)
      }
    })

    it('sin datos, con una etiqueta o un producto que no existe no cambia nada', async () => {
      await tag('t-1')
      expect(await tag('')).toMatchObject({ success: false, errors: [{ type: 'required' }] })
      expect(await tag('no-existe')).toMatchObject({ success: false, message: 'El tag no existe' })
      expect(await tag('t-2', 'no-existe')).toMatchObject({ success: false })
      expect(await saved()).toBe('t-1')
    })
  })

  describe('horario de venta del producto', () => {
    type Day = { pId?: string, dayAvailable?: number, startDate?: string, endDate?: string }
    let available: Record<string, (...args: unknown[]) => Promise<{ success: boolean, errors?: unknown[] }>>
    const at = { restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } } }
    const day = (dayAvailable: number, startDate = '08:00', endDate = '12:00', pId = 'cafe'): Day => ({ pId, dayAvailable, startDate, endDate })
    const register = async (input: Day[]) => await available.registerAvailableProduct({}, { input }, at)
    const replace = async (input: Day[]) => await available.updateAvailableProduct({}, { pId: 'cafe', input }, at)
    const week = async () => (await query<{ dayAvailable: number, startDate: string, endDate: string }>(`SELECT "dayAvailable","startDate","endDate" FROM ${table('product_availables')} WHERE "pId"='cafe' ORDER BY "dayAvailable"`))
      .map(row => `${row.dayAvailable} ${row.startDate}-${row.endDate}`)

    beforeAll(async () => {
      ({ productAvailableResolvers: { Mutation: available } } = await import('../interfaces/graphql/resolvers/products-available.resolver') as unknown as { productAvailableResolvers: { Mutation: typeof available } })
    })

    it('registrar guarda los días; repetir no los duplica y un día ya registrado toma el horario nuevo', async () => {
      const input = [day(1), day(2)]

      expect(await register(input)).toMatchObject({ success: true })
      expect(await register(input)).toMatchObject({ success: true })
      expect(await week()).toEqual(['1 08:00-12:00', '2 08:00-12:00'])
      expect(await register([day(2, '14:00', '18:00'), day(3)])).toMatchObject({ success: true })
      expect(await week()).toEqual(['1 08:00-12:00', '2 14:00-18:00', '3 08:00-12:00'])
    })

    it('dos envíos simultáneos dejan un horario por día', async () => {
      const answers = await Promise.all([register([day(1), day(2)]), register([day(1), day(2)])])

      expect(answers.map(answer => answer.success)).toEqual([true, true])
      expect(await week()).toEqual(['1 08:00-12:00', '2 08:00-12:00'])
    })

    it.each<[string, Day[]]>([
      ['la hora final antes de la inicial', [day(1), day(2, '12:00', '08:00')]],
      ['una hora que no existe', [day(1), day(2, '25:00', '26:00')]],
      ['un día fuera de la semana', [day(1), day(7)]],
      ['un producto que no existe', [day(1), day(2, '08:00', '12:00', 'no-existe')]]
    ])('registrar con %s no guarda ningún día', async (_name, input) => {
      expect(await register(input)).toMatchObject({ success: false })
      expect(await week()).toEqual([])
    })

    it('registrar sin decir el día no guarda nada', async () => {
      expect(await register([day(1), { pId: 'cafe', startDate: '08:00', endDate: '12:00' }])).toMatchObject({ success: false, message: 'Indica el día de la semana de cada horario.' })
      expect(await week()).toEqual([])
    })

    it('actualizar reemplaza la semana, repetir no cambia nada, se puede volver atrás y vaciar', async () => {
      const first = [day(1), day(2)]

      await register(first)
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await replace([day(2, '09:00', '10:00'), day(5)])).toMatchObject({ success: true })
        expect(await week()).toEqual(['2 09:00-10:00', '5 08:00-12:00'])
      }
      await replace(first)
      expect(await week()).toEqual(['1 08:00-12:00', '2 08:00-12:00'])
      expect(await replace([])).toMatchObject({ success: true })
      expect(await week()).toEqual([])
    })

    it('actualizar con un horario inválido conserva la semana anterior', async () => {
      await register([day(1)])
      for (const input of [[day(1, '12:00', '08:00')], [day(9)], [day(1, '8am', '12:00')]]) expect(await replace(input)).toMatchObject({ success: false })
      expect(await week()).toEqual(['1 08:00-12:00'])
    })

    it('dos personas actualizan a la vez: queda completa la semana de una de las dos, sin mezclarlas', async () => {
      await register([day(1)])
      const answers = await Promise.all([replace([day(2), day(3)]), replace([day(4), day(5)])])

      expect(answers.some(answer => answer.success)).toBe(true)
      expect([['2 08:00-12:00', '3 08:00-12:00'], ['4 08:00-12:00', '5 08:00-12:00']]).toContainEqual(await week())
    })
  })
})
