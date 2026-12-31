/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-entries-it'
const actor = { id: 'owner-en', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const inventory = () => require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers
const stockResolvers = () => require('../interfaces/graphql/resolvers/stock.resolver').stockResolvers
const extraResolvers = () => require('@modules/product_extra/interfaces/graphql/resolvers/product-extra.resolver')
const context = (access: Record<string, unknown> = { isOwner: true, permissions: {} }) => ({
  restaurant: STORE, access: { idStore: STORE, ...access }, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }
})

describe('Entradas de inventario por origen — integración SQLite', () => {
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async (query: string, replacements: Record<string, unknown> = {}) => await db().query(query, { replacements, type: 'SELECT' }) as Array<Record<string, unknown>>
  const product = async (name: string, stock: number, extra: Record<string, unknown> = {}) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant)
    .create({ pName: name, pCode: name, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock, ...extra })).get('pId'))
  const stockOf = async (id: string) => Number((await sql(`SELECT "stock" FROM ${t('product_models')} WHERE "pId"=:id`, { id }))[0].stock)
  const layer = async (id: string) => (await sql(`SELECT "qtyOnHand","valueMinor" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { id }))[0]
  const kardex = async (id: string) => await sql(`SELECT "delta","unitCostMinor","valueDeltaMinor","sourceDocType" FROM ${t('stock_history')} WHERE "pId"=:id AND "sourceDocType"='INVENTORY_ENTRY' ORDER BY "createdAt","delta" DESC`, { id })
  /** Asientos de la entrada: el id del documento es el sufijo de `sourceId`. */
  const lines = async (id: string) => await sql(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit"
     FROM ${t('inventory_entries')} n JOIN ${t('journal_entries')} e ON e."sourceType"='INVENTORY_VALUATION' AND e."sourceId" LIKE '%' || n."id"
     JOIN ${t('journal_entry_lines')} l ON l."entryId"=e."id" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE n."unitId"=:id ORDER BY n."createdAt", l."lineNo"`, { id })
  let seq = 0
  const enter = async (unitId: string, input: Record<string, unknown>, ctx = context()) =>
    await inventory().Mutation.registerInventoryEntry(null, { input: { idempotencyKey: `entry-key-${++seq}`, unitId, ...input } }, ctx)
  const describeOf = async (unitId: string) => await inventory().Query.inventoryEntryContext(null, { unitId }, context())
  const open = async (unitId: string, unitCost: string) => await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${unitId}`, lines: [{ unitType: 'PRODUCT', unitId, unitCost }] }, context())

  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  it('sobrante: entra al promedio con Dr 1435 / Cr 429505 y exige motivo', async () => {
    const id = await product('Gaseosa', 10)

    await open(id, '107.10')
    expect(await enter(id, { origin: 'COUNT', units: 2 })).toMatchObject({ success: false, code: 'INVENTORY_ENTRY_NOTE_REQUIRED' })
    expect(await enter(id, { origin: 'COUNT', units: 2, note: 'Aparecieron en bodega' })).toMatchObject({ success: true, stock: 12, unitCost: '107.10', value: '214.20', replayed: false })
    expect(await layer(id)).toEqual({ qtyOnHand: 12, valueMinor: 128520 })
    expect(await kardex(id)).toEqual([{ delta: 2, unitCostMinor: 10710, valueDeltaMinor: 21420, sourceDocType: 'INVENTORY_ENTRY' }])
    expect(await lines(id)).toEqual([{ account: '1435', debit: 21420, credit: 0 }, { account: '429505', debit: 0, credit: 21420 }])
    expect(await describeOf(id)).toMatchObject({ stock: 12, averageCost: '107.10', uncostedUnits: 0, lastOrigin: 'COUNT' })
  })

  it('preparación propia sin costo conocido: solo cantidad, sin proveedor, sin asiento y sin inventar costo', async () => {
    const id = await product('Almuerzo', 0)

    expect(await enter(id, { origin: 'PRODUCTION', units: 20 })).toMatchObject({ success: true, stock: 20, unitCost: null, value: null })
    expect(await enter(id, { origin: 'PRODUCTION', units: 5 })).toMatchObject({ success: true, stock: 25 })
    expect(await lines(id)).toEqual([])
    expect(await describeOf(id)).toMatchObject({ averageCost: null, uncostedUnits: 25, lastOrigin: 'PRODUCTION' })
  })

  it('preparación con costo: Dr 1435 / Cr 519540; sin indicarlo, la siguiente tanda usa el promedio', async () => {
    const id = await product('Torta', 0)

    expect(await enter(id, { origin: 'PRODUCTION', units: 4, unitCost: '25.50' })).toMatchObject({ success: true, value: '102.00' })
    expect(await enter(id, { origin: 'PRODUCTION', units: 2 })).toMatchObject({ success: true, unitCost: '25.50', value: '51.00' })
    expect(await layer(id)).toEqual({ qtyOnHand: 6, valueMinor: 15300 })
    expect(await lines(id)).toEqual([
      { account: '1435', debit: 10200, credit: 0 }, { account: '519540', debit: 0, credit: 10200 },
      { account: '1435', debit: 5100, credit: 0 }, { account: '519540', debit: 0, credit: 5100 }
    ])
  })

  it('un plato con receta no recibe unidades preparadas', async () => {
    const insumo = await product('Harina', 100)
    const plate = await product('Pizza', 0, { manageStock: false })
    const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository')

    await new SequelizeRecipeRepository(STORE).save(plate, [{ ingredientId: insumo, qty: 2 }], actor.id)
    expect(await enter(plate, { origin: 'PRODUCTION', units: 3 })).toMatchObject({ success: false, code: 'INVENTORY_ENTRY_HAS_RECIPE' })
    const unmanaged = await product('Servicio', 0, { manageStock: false })

    expect(await enter(unmanaged, { origin: 'PRODUCTION', units: 3 })).toMatchObject({ success: false, code: 'INVENTORY_UNMANAGED' })
  })

  it('ya las tenía: valora existentes y nuevas contra 360510; no aplica con costo', async () => {
    const id = await product('Arroz', 4)

    expect(await enter(id, { origin: 'OPENING', units: 6 })).toMatchObject({ success: false, code: 'INVENTORY_ENTRY_COST_REQUIRED' })
    expect(await enter(id, { origin: 'OPENING', units: 6, unitCost: '10' })).toMatchObject({ success: true, stock: 10, value: '100.00' })
    expect(await layer(id)).toEqual({ qtyOnHand: 10, valueMinor: 10000 })
    expect(await lines(id)).toEqual([{ account: '1435', debit: 10000, credit: 0 }, { account: '360510', debit: 0, credit: 10000 }])
    expect((await kardex(id)).reduce((sum, row) => sum + Number(row.valueDeltaMinor), 0)).toBe(10000)
    expect(await enter(id, { origin: 'OPENING', units: 1, unitCost: '10' })).toMatchObject({ success: false, code: 'INVENTORY_ENTRY_ALREADY_COSTED' })
    expect(await stockOf(id)).toBe(10)
  })

  it('permisos: sobrante exige inventory.update y apertura finance.approve', async () => {
    const id = await product('Permisos', 0)
    const seller = context({ isOwner: false, permissions: { inventory: ['create'] } })

    expect(await enter(id, { origin: 'COUNT', units: 1, note: 'x' }, seller)).toMatchObject({ code: 'INVENTORY_ENTRY_FORBIDDEN' })
    expect(await enter(id, { origin: 'OPENING', units: 1, unitCost: '5' }, seller)).toMatchObject({ code: 'INVENTORY_ENTRY_FORBIDDEN' })
    expect(await enter(id, { origin: 'PRODUCTION', units: 1 }, seller)).toMatchObject({ success: true, stock: 1 })
  })

  it('idempotencia: el reintento simultáneo no duplica; la misma clave con otros datos se rechaza', async () => {
    const id = await product('Doble clic', 0)
    const input = { idempotencyKey: 'entry-same-key', unitId: id, origin: 'PRODUCTION', units: 3, unitCost: '10' }
    const send = async (patch = {}) => await inventory().Mutation.registerInventoryEntry(null, { input: { ...input, ...patch } }, context())
    const results = await Promise.all([send(), send(), send()])

    expect(results.map(result => result.replayed).sort()).toEqual([false, true, true])
    expect(await send({ units: 4 })).toMatchObject({ success: false, code: 'INVENTORY_ENTRY_CONFLICT' })
    expect(await stockOf(id)).toBe(3)
    expect(await lines(id)).toHaveLength(2)
  })

  it('las vías antiguas no pueden borrar el costo: producto y complemento', async () => {
    const id = await product('Con costo', 5)
    const raise = async (stock: number) => await stockResolvers().Mutation.restockProduct(undefined, { input: { pId: id, stock } }, context())

    expect(await raise(6)).toMatchObject({ success: true })
    await open(id, '10')
    expect(await raise(9)).toMatchObject({ success: false, code: 'INVENTORY_COST_REQUIRED', data: { stock: 6 } })
    expect(await layer(id)).toEqual({ qtyOnHand: 6, valueMinor: 6000 })

    const extra = String((await sandbox.db.models.ProductExtra.schema(sandbox.db.tenant).create({ pId: id, extraName: 'Queso', extraPrice: 500, manageStock: true, stock: 2, state: 1, idStore: STORE })).get('exPid'))
    const edit = async (extraName: string, stock: number) => await Object.values(extraResolvers() as Record<string, any>).find(value => value?.Mutation?.editExtraProductFoods)
      .Mutation.editExtraProductFoods(undefined, { exPid: extra, extraName, extraPrice: 500, manageStock: true, stock }, context())

    expect(await edit('Queso', 3)).toMatchObject({ success: true })
    expect(await enter(extra, { unitType: 'EXTRA', origin: 'OPENING', units: 1, unitCost: '2' })).toMatchObject({ success: true, stock: 4 })
    expect(await edit('Renombrado', 9)).toMatchObject({ success: false })
    const [row] = await sql(`SELECT "extraName","stock" FROM ${t('products_extras')} WHERE "exPid"=:extra`, { extra })

    expect(row).toEqual({ extraName: 'Queso', stock: 4 })
    // Sin subir existencias el complemento se sigue editando.
    expect(await edit('Renombrado', 4)).toMatchObject({ success: true })
  })

  it('agotar unidades sin costo no bloquea la compra siguiente', async () => {
    const id = await product('Agotado', 2)
    const { SaleCosting } = require('@modules/inventory_valuation/application/sale-costing')

    await db().transaction(async (transaction: unknown) => {
      await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ stock: 0 }, { where: { pId: id }, transaction })
      await new SaleCosting(STORE, transaction).issue({ unitType: 'PRODUCT', unitId: id }, 2, 'T-agotado')
    })
    const supplierId = (await parties().Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false } }, context())).thirdParty.id

    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'receive-after-zero', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: id, qty: 3, unitCost: '10' }] } }, context()))
      .toMatchObject({ success: true })
    expect(await layer(id)).toEqual({ qtyOnHand: 3, valueMinor: 3000 })
  })

  it('el tipo de producto se guarda al crear y editar, rechaza valores ajenos y llega a la entrada', async () => {
    const products = require('@modules/products/interfaces/graphql/resolvers/products.resolver')
    const resolver = Object.values(products as Record<string, any>).find(value => value?.Mutation?.editProductFoods)
    const id = await product('Lasaña', 0, { supplyType: 'PREPARED' })

    expect(await describeOf(id)).toMatchObject({ supplyType: 'PREPARED', hasRecipe: false })
    const edit = async (supplyType: string) => await resolver.Mutation.editProductFoods(undefined, { input: { pId: id, supplyType } }, context())

    expect(await edit('PURCHASED')).toMatchObject({ success: true })
    expect(await describeOf(id)).toMatchObject({ supplyType: 'PURCHASED' })
    expect(await edit('OTRO')).toMatchObject({ success: false, message: 'El tipo de producto no es válido.' })
    expect((await sql(`SELECT name FROM pragma_table_info('${sandbox.db.tenant}.product_models_sold') WHERE name='supplyType'`))).toEqual([])
    const migration = require('@modules/products/infrastructure/db/sequelize/migrations/ddl/20261221110000-add-supply-type-to-products')

    await expect(migration.up(db().getQueryInterface(), sandbox.db.tenant)).resolves.toBeUndefined()
  })

  it('la unidad de medida es opcional y se puede quitar; se guarda al crear y editar sin mover precio ni existencias, y rechaza valores ajenos', async () => {
    const products = require('@modules/products/interfaces/graphql/resolvers/products.resolver')
    const resolver = Object.values(products as Record<string, any>).find(value => value?.Mutation?.editProductFoods)
    const row = async (id: string) => (await sql(`SELECT "measureUnit", "stock", "ProPrice" FROM "${sandbox.db.tenant}.product_models" WHERE "pId"='${id}'`))[0]
    const id = await product('Lomo', 7, { measureUnit: 'KILOGRAM' })
    const before = await row(id) as any

    expect(before).toMatchObject({ measureUnit: 'KILOGRAM', stock: 7 })
    const edit = async (measureUnit: string | null) => await resolver.Mutation.editProductFoods(undefined, { input: { pId: id, measureUnit } }, context())

    expect(await edit('POUND')).toMatchObject({ success: true })
    expect(await row(id)).toEqual({ ...before, measureUnit: 'POUND' })
    expect(await edit(null)).toMatchObject({ success: true })
    expect(await row(id)).toEqual({ ...before, measureUnit: null })
    expect(await row(await product('Pan', 1))).toMatchObject({ measureUnit: null })
    expect(await edit('PIEDRA')).toMatchObject({ success: false, message: 'El tipo de unidad de medida no es válido.' })
    // La línea vendida no lo guarda: escribirlo fallaría, porque la migración no crea esa columna.
    const { columnsProductSold } = require('@modules/products/infrastructure/db/sequelize/models/sequelize-product-sold.model')

    expect(columnsProductSold).not.toHaveProperty('measureUnit')
    expect(columnsProductSold).not.toHaveProperty('supplyType')
    // Existencias lee una lista cerrada de columnas.
    const { MANAGED_PRODUCT_ATTRIBUTES } = require('../infrastructure/repositories/managed-units-hydration')

    expect(MANAGED_PRODUCT_ATTRIBUTES).toContain('measureUnit')
    const migration = require('@modules/products/infrastructure/db/sequelize/migrations/ddl/20261226130000-add-measure-unit-to-products')

    await expect(migration.up(db().getQueryInterface(), sandbox.db.tenant)).resolves.toBeUndefined()
  })

  it('la migración es repetible', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261221100000-inventory-entries')

    await expect(migration.up(db().getQueryInterface(), sandbox.db.tenant)).resolves.toBeUndefined()
  })
})
