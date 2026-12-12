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
    expect(costs.get(`PRODUCT:${ids.burger}`)).toEqual({ costMinor: 12200n, unknownQty: 0 })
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
})
