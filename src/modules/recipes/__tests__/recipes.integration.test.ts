/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-recipe-it'
const actor = { id: 'owner-recipe', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

/** Caso L del roadmap 07: hamburguesa = 1 pan (800) + 150 g carne (30/g) + 20 g queso (40/g) → costo 6.100. */
describe('Recetas (F13) — integración SQLite', () => {
  const ids: Record<string, string> = {}
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const repo = () => new (require('../infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE)
  const unit = () => new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
  const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
  const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
  const stock = async (id: string) => Number((await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true }) as unknown as { stock: number }).stock)

  beforeAll(async () => {
    await sandbox.setup()
    for (const [key, name, manageStock, stockQty] of [['burger', 'Hamburguesa', false, 0], ['bread', 'Pan', true, 10], ['meat', 'Carne (g)', true, 1000], ['cheese', 'Queso (g)', true, 500]] as const) {
      ids[key] = String((await product().create({ pName: name, pCode: key, ProPrice: 21600, pState: 1, idStore: STORE, manageStock, stock: stockQty })).get('pId'))
    }
    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'recipe-open-01', lines: [
      { unitType: 'PRODUCT', unitId: ids.bread, unitCost: '8' }, { unitType: 'PRODUCT', unitId: ids.meat, unitCost: '0.3' }, { unitType: 'PRODUCT', unitId: ids.cheese, unitCost: '0.4' }
    ] }, context())
  })
  afterAll(async () => { await sandbox.teardown() })

  it('rechaza recetas inválidas: plato con stock propio, insumo sin control, cantidades no enteras', async () => {
    await expect(repo().save(ids.bread, [{ ingredientId: ids.meat, qty: 10 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_PRODUCT_MANAGES_STOCK' })
    await expect(repo().save(ids.burger, [{ ingredientId: ids.burger, qty: 1 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_SELF_REFERENCE' })
    await expect(repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 1.5 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_INVALID_QTY' })
  })

  it('guarda versiones y estima el costo al promedio (caso L: 61,00 con costos en centavos de la prueba)', async () => {
    await repo().save(ids.burger, [{ ingredientId: ids.bread, qty: 1 }, { ingredientId: ids.meat, qty: 100 }], actor.id)
    const view = await repo().save(ids.burger, [{ ingredientId: ids.bread, qty: 1 }, { ingredientId: ids.meat, qty: 150 }, { ingredientId: ids.cheese, qty: 20 }], actor.id)

    expect(view).toMatchObject({ version: 2, complete: true, cost: '61.00' })
  })

  it('venta del plato: descuenta insumos, congela su costo atribuido al plato y postea 6135', async () => {
    const { SaleCosting } = require('@modules/inventory_valuation/application/sale-costing')

    await unit().transaction(async (port: unknown, transaction: unknown) => {
      const exploded = await repo().explode(ids.burger, 2, transaction)

      expect(exploded.map((line: { qty: number }) => line.qty).sort((a: number, b: number) => a - b)).toEqual([2, 40, 300])
      for (const line of exploded) {
        await product().update({ stock: (await stock(line.ingredientId)) - line.qty }, { where: { pId: line.ingredientId }, transaction })
        await new SaleCosting(STORE, transaction).issue({ unitType: 'PRODUCT', unitId: line.ingredientId }, line.qty, 'V-R1', { productId: ids.burger, recipeId: line.recipeId })
      }
      await new SaleCosting(STORE, transaction).post(port, { saleRef: 'V-R1', saleId: 'sale-r1', actorId: actor.id, accountingDate: '2026-12-09' })
    })
    expect([await stock(ids.bread), await stock(ids.meat), await stock(ids.cheese)]).toEqual([8, 700, 460])
    const entry = await db().query(`SELECT l."debitMinor" AS "debit" FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id"=l."entryId"
      WHERE e."sourceType"='SALE_COST' AND e."sourceId"='V-R1' AND l."debitMinor" > 0`, { type: 'SELECT' })

    expect(entry).toEqual([{ debit: 12200 }])
    const costs = await require('@modules/inventory_valuation/application/unit-costs').loadUnitCosts(STORE, new Date('2000-01-01'), new Date('2100-01-01'))

    expect(costs.get(`PRODUCT:${ids.burger}`)).toEqual({ costMinor: 12200n, unknownQty: 0, soldQty: 342 })
  })

  it('reserva insumos al enviar platos a una mesa y los libera al cancelar, sin cambiar existencias', async () => {
    const { TableSessionService } = require('@modules/tables/application/table-sessions.service')
    const { SequelizeTableSessionRepository } = require('@modules/tables/infrastructure/repositories/sequelize-table-session.repository')
    const tableId = '11111111-1111-4111-8111-111111111112'

    await db().query(`INSERT INTO ${t('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:id,'Mesa receta',4,'Salón',1,:at,:at)`, { replacements: { id: tableId, at: new Date().toISOString() } })
    const service = new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), { product: async (pId: string) => ({ pId, name: 'Hamburguesa', unitPriceMinor: '2160000' }), extras: async () => [] }, { publish: () => undefined })
    const opened = await service.open({ tableId, requestKey: 'recipe-table-open' }, actor)
    const added = await service.addItems({ sessionId: opened.session.sessionId, expectedVersion: 1, items: [{ pId: ids.burger, quantity: 2 }] }, actor)
    const reserved = await unit().read(async (port: unknown) => await new (require('@modules/stock/infrastructure/reservations/inventory-ledger').InventoryLedger)(port, STORE).reserved([{ unitType: 'PRODUCT', unitId: ids.meat }]))

    expect(reserved.get(`PRODUCT:${ids.meat}`)).toBe(300)
    // Insumo apagado con la receta activa (dato anterior a la regla): al encenderlo la mesa lo vuelve a apartar.
    const { InventoryLedger } = require('@modules/stock/infrastructure/reservations/inventory-ledger')

    await unit().transaction(async (port: unknown) => { await new InventoryLedger(port, STORE).syncManagement({ unitType: 'PRODUCT', unitId: ids.meat }, false) })
    await unit().transaction(async (port: unknown) => { expect(await new InventoryLedger(port, STORE).syncManagement({ unitType: 'PRODUCT', unitId: ids.meat }, true)).toBe(300) })
    expect(await stock(ids.meat)).toBe(700)
    await expect(repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 50 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_IN_USE' })
    await expect(repo().remove(ids.burger)).rejects.toMatchObject({ code: 'RECIPE_IN_USE' })
    await expect(service.addItems({ sessionId: opened.session.sessionId, items: [{ pId: ids.burger, quantity: 3 }] }, actor)).rejects.toMatchObject({ code: 'TABLE_STOCK_UNAVAILABLE' })
    await service.cancel({ sessionId: opened.session.sessionId, expectedVersion: added.session.version, reason: 'Cliente canceló' }, actor, { canApprove: true })
    const released = await unit().read(async (port: unknown) => await new (require('@modules/stock/infrastructure/reservations/inventory-ledger').InventoryLedger)(port, STORE).reserved([{ unitType: 'PRODUCT', unitId: ids.meat }]))

    expect(released.get(`PRODUCT:${ids.meat}`) ?? 0).toBe(0)
    expect(await stock(ids.meat)).toBe(700)
    expect((await repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 50 }], actor.id)).version).toBe(3)
  })

  describe('insumos eliminados, pedidos en espera y versiones', () => {
    const activeVersions = async () => (await db().query(`SELECT "version","active" FROM ${t('product_recipes')} WHERE "productId"=:id ORDER BY "version"`, { replacements: { id: ids.burger }, type: 'SELECT' }) as Array<{ version: number, active: number }>).filter(row => Number(row.active) === 1).map(row => Number(row.version))
    const order = async (id: string, status: string, snapshot: unknown) => await db().query(
      `INSERT INTO ${t('pending_sales')} ("id","idStore","ticket","status","total","snapshot","createdBy","updatedBy","createdAt","updatedAt") VALUES (:id,:store,:id,:status,'0',:snapshot,'w','w',:at,:at)`,
      { replacements: { id, store: STORE, status, snapshot: typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot), at: new Date().toISOString() } })
    const waiting = () => ({ products: [{ pId: ids.burger, ProQuantity: 1, dataExtra: [] }] })

    it('eliminar un insumo avisa los platos afectados y no lo impide', async () => {
      const { DisableProductInventoryUseCase } = require('@modules/stock/application/use-cases/disable-product-inventory.usecase')
      const useCase = new DisableProductInventoryUseCase(STORE, unit())

      expect((await useCase.impact(ids.meat)).recipeDishes).toEqual(['Hamburguesa'])
      expect((await useCase.impact(ids.burger)).recipeDishes).toEqual([])
      expect(await useCase.execute({ pId: ids.meat }, { id: actor.id, canApprove: false })).toMatchObject({ stateChanged: true })
      const before = await activeVersions()

      await expect(repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 40 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_INGREDIENT_INACTIVE', message: expect.stringContaining('Carne (g)') })
      expect(await activeVersions()).toEqual(before)
      await product().update({ pState: 1 }, { where: { pId: ids.meat } })
    })

    it('con un pedido en espera no se cambia ni se quita la receta; al cerrarlo sí', async () => {
      const before = await activeVersions()

      await order('p-roto', 'PENDING', '{roto')
      await order('p-espera', 'PENDING', waiting())
      await expect(repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 40 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_IN_USE' })
      await expect(repo().remove(ids.burger)).rejects.toMatchObject({ code: 'RECIPE_IN_USE' })
      expect(await activeVersions()).toEqual(before)
      await db().query(`UPDATE ${t('pending_sales')} SET "status"='CANCELLED' WHERE "id"='p-espera'`)
      expect((await repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 40 }], actor.id)).version).toBe(before[0] + 1)
    })

    it('dos guardados a la vez dejan una sola receta activa', async () => {
      const [start] = await activeVersions()

      await Promise.all([repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 41 }], actor.id), repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 42 }], actor.id)])
      expect(await activeVersions()).toEqual([start + 2])
    })

    it('receta vacía o con un insumo repetido no se guarda', async () => {
      const before = await activeVersions()

      await expect(repo().save(ids.burger, [], actor.id)).rejects.toThrow()
      await expect(repo().save(ids.burger, [{ ingredientId: ids.meat, qty: 1 }, { ingredientId: ids.meat, qty: 2 }], actor.id)).rejects.toThrow()
      await expect(repo().save(ids.burger, [{ ingredientId: 'no-existe', qty: 1 }], actor.id)).rejects.toMatchObject({ code: 'RECIPE_INGREDIENT_NOT_FOUND' })
      expect(await activeVersions()).toEqual(before)
    })

    it('quitar la receta: el plato deja de descontar insumos y repetirlo responde que no había', async () => {
      expect(await repo().remove(ids.burger)).toBe(true)
      await unit().transaction(async (_port: unknown, transaction: unknown) => { expect(await repo().explode(ids.burger, 1, transaction)).toBeNull() })
      expect(await repo().remove(ids.burger)).toBe(false)
      const { recipesResolvers } = require('../interfaces/graphql/resolvers/recipes.resolver')

      expect(await recipesResolvers.Mutation.removeProductRecipe(null, { productId: ids.burger }, { ...context(), access: { idStore: STORE, isOwner: true, permissions: {} } })).toMatchObject({ success: false, code: 'RECIPE_NOT_FOUND' })
      expect(await activeVersions()).toEqual([])
    })
  })

  describe('dos personas con la misma receta', () => {
    const access = () => ({ ...context(), access: { idStore: STORE, isOwner: true, permissions: {} } })
    const mutation = () => require('../interfaces/graphql/resolvers/recipes.resolver').recipesResolvers.Mutation
    const save = async (qty: number, expectedVersion?: number) => await mutation().saveProductRecipe(null, { productId: ids.burger, lines: [{ ingredientId: ids.meat, qty }], expectedVersion }, access())
    const remove = async (expectedVersion?: number) => await mutation().removeProductRecipe(null, { productId: ids.burger, expectedVersion }, access())
    const current = async () => { const view = await repo().get(ids.burger)

 return view ? [view.version, view.lines.map((line: { qty: number }) => line.qty)] : null }

    beforeEach(async () => { await repo().remove(ids.burger) })

    it('la segunda, con la versión vieja, no pisa a la primera; al releer sí guarda', async () => {
      const start = (await save(10, 0)).recipe.version

      expect(await save(20, start)).toMatchObject({ success: true, recipe: { version: start + 1 } })
      const late = await save(30, start)

      expect(late).toMatchObject({ success: false, code: 'RECIPE_CHANGED' })
      expect(late.message).toContain(`versión ${start + 1}`)
      expect(await current()).toEqual([start + 1, [20]])
      expect(await save(30, start + 1)).toMatchObject({ success: true })
      expect(await current()).toEqual([start + 2, [30]])
    })

    it('repetir el mismo guardado no crea otra versión', async () => {
      const start = (await save(10, 0)).recipe.version

      expect(await save(10, 0)).toMatchObject({ success: true, recipe: { version: start } })
      expect(await current()).toEqual([start, [10]])
    })

    it('dos guardados simultáneos desde la misma versión: solo uno entra', async () => {
      const start = (await save(10, 0)).recipe.version
      const answers = await Promise.all([save(20, start), save(30, start)])

      expect(answers.map(answer => answer.success).sort()).toEqual([false, true])
      expect(await current()).toEqual([start + 1, [answers[0].success ? 20 : 30]])
    })

    it('no se quita una receta que otra persona acaba de cambiar, ni se guarda sobre una que ya quitó', async () => {
      const start = (await save(10, 0)).recipe.version

      await save(20, start)
      expect(await remove(start)).toMatchObject({ success: false, code: 'RECIPE_CHANGED' })
      expect(await current()).toEqual([start + 1, [20]])
      expect(await remove(start + 1)).toMatchObject({ success: true })
      const late = await save(30, start + 1)

      expect(late).toMatchObject({ success: false, code: 'RECIPE_CHANGED' })
      expect(late.message).toContain('quitó esta receta')
      expect(await current()).toBeNull()
    })

    it('se puede volver a la receta anterior escribiéndola: queda como versión nueva', async () => {
      const start = (await save(10, 0)).recipe.version

      await save(20, start)
      expect(await save(10, start + 1)).toMatchObject({ success: true })
      expect(await current()).toEqual([start + 2, [10]])
      await remove(start + 2)
      expect(await save(10, 0)).toMatchObject({ success: true })
      expect((await current())?.[1]).toEqual([10])
    })

    it('un cliente anterior, sin versión, sigue guardando', async () => {
      await save(10)
      expect(await save(20)).toMatchObject({ success: true })
      expect((await current())?.[1]).toEqual([20])
    })
  })
})
