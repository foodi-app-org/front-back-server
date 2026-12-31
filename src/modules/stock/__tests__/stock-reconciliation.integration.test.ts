/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * R7.01 (INV-12): kardex conciliable (`stock` = Σ `delta`) sobre un tenant real en SQLite:
 * alta con stock, activación de manageStock, migración de saldo de apertura y query de conciliación.
 */
const STORE = 'store-stock-recon-it'
const owner = { id: 'owner-1' }
const sandbox = createTenantSandbox(STORE, owner)
const context = { restaurant: STORE, User: { id: owner.id, restaurant: { idStore: STORE } } }

jest.setTimeout(120_000)

describe('R7.01 kardex conciliable — integración SQLite', () => {
  const load = () => ({
    products: new (require('../../products/infrastructure/repositories/sequelize.controller.repository').SequelizeProductRepository)(sandbox.db.tenant),
    stock: new (require('../infrastructure/repositories/sequelize.controller.repository').SequelizeStockRepository)(sandbox.db.tenant),
    migration: require('../infrastructure/db/sequelize/migrations/dml/20261201210000-stock-opening-balance'),
    query: require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers.Query
  })
  const history = () => sandbox.db.models.StockHistory.schema(sandbox.db.tenant)
  const kardex = async (pId: string) => (await history().findAll({ where: { pId }, order: [['createdAt', 'ASC']], raw: true }))
    .map((r: any) => ({ delta: Number(r.delta), type: r.type, meta: JSON.parse(r.meta) }))
  const sum = async (pId: string) => (await kardex(pId)).reduce((total, row) => total + row.delta, 0)
  const stockOf = async (pId: string) => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(pId)).get('stock'))
  const legacy = async (pName: string, stock: number, extra: Record<string, unknown> = {}) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
    pName, pCode: pName, ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock, ...extra
  })).get('pId'))
  const reconciliation = async () => await load().query.stockReconciliation(undefined, {}, context)

  beforeAll(async () => { await sandbox.setup() })
  afterAll(() => sandbox.teardown())

  it('crear un producto con stock 10 deja Σ delta = 10 (RESTOCK initial)', async () => {
    const created = await load().products.create({ pName: 'Gaseosa', ProPrice: 3000, idStore: STORE, manageStock: true, stock: 10 })
    const pId = String(created.get('pId'))

    expect(await kardex(pId)).toEqual([{ delta: 10, type: 'RESTOCK', meta: { initial: true, reason: 'initial-stock' } }])
    expect(await sum(pId)).toBe(await stockOf(pId))
  })

  it('crear gestionado con stock 0 no escribe movimiento inicial (N25)', async () => {
    const created = await load().products.create({ pName: 'Agotado', ProPrice: 3000, idStore: STORE, manageStock: true, stock: 0 })
    const pId = String(created.get('pId'))

    expect(await kardex(pId)).toEqual([])
    expect(await stockOf(pId)).toBe(0)
  })

  it('crear sin control de inventario no escribe en el kardex', async () => {
    const created = await load().products.create({ pName: 'Servicio', ProPrice: 3000, idStore: STORE, manageStock: false, stock: 0 })

    expect(await kardex(String(created.get('pId')))).toEqual([])
  })

  it('activar manageStock con 5 registra delta 5 y el kardex cuadra', async () => {
    const pId = String((await load().products.create({ pName: 'Jugo', ProPrice: 2000, idStore: STORE, manageStock: true, stock: 5 })).get('pId'))

    await load().stock.updateProductManageStock(pId, false)
    expect(await sum(pId)).toBe(0)
    const result = await load().stock.updateProductManageStock(pId, true)

    expect(result).toMatchObject({ manageStock: true, stock: 5 })
    expect((await kardex(pId)).at(-1)).toMatchObject({ delta: 5, type: 'ADJUST', meta: { reason: 'manage-stock-enabled' } })
    expect(await sum(pId)).toBe(5)
  })

  it('la conciliación lista los descuadrados y la migración los deja en 0 sin tocar stock (idempotente)', async () => {
    const short = await legacy('Legado faltante', 7)

    await history().create({ pId: short, delta: -3, type: 'DECREMENT', meta: '{}', createdAt: new Date(), updatedAt: new Date() })
    const excess = await legacy('Legado sobrante', 0)

    await history().create({ pId: excess, delta: 2, type: 'RESTOCK', meta: '{}', createdAt: new Date(), updatedAt: new Date() })
    // Fuera de alcance (H11): sin control de inventario o archivado, aunque stock ≠ Σ delta.
    const unmanaged = await legacy('Legado no gestionado', 4, { manageStock: false })
    const archived = await legacy('Legado archivado', 6, { pState: -1 })

    expect(await reconciliation()).toEqual([
      { pId: short, pName: 'Legado faltante', manageStock: true, stock: 7, kardex: -3, difference: 10 },
      { pId: excess, pName: 'Legado sobrante', manageStock: true, stock: 0, kardex: 2, difference: -2 }
    ])

    const qi = sandbox.db.connect().getQueryInterface()

    await load().migration.up(qi, sandbox.db.tenant)
    expect((await kardex(short)).at(-1)).toEqual({ delta: 10, type: 'RESTOCK', meta: { reason: 'opening-balance', stock: 7, kardex: -3, initial: true } })
    expect((await kardex(excess)).at(-1)).toEqual({ delta: -2, type: 'ADJUST', meta: { reason: 'opening-balance', stock: 0, kardex: 2 } })
    expect(await stockOf(short)).toBe(7)
    expect(await sum(short)).toBe(7)
    expect(await stockOf(excess)).toBe(0)
    expect(await sum(excess)).toBe(0)
    expect(await reconciliation()).toEqual([])
    expect(await kardex(unmanaged)).toEqual([])
    expect(await kardex(archived)).toEqual([])
    expect(await stockOf(unmanaged)).toBe(4)

    const before = await history().count()

    await load().migration.up(qi, sandbox.db.tenant)
    expect(await history().count()).toBe(before)
  })

  it('la migración ignora un tenant sin tablas y relanza cualquier otro error (H10)', async () => {
    const qi = sandbox.db.connect().getQueryInterface()

    await expect(load().migration.up(qi, 'tenant_sin-tablas')).resolves.toBeUndefined()
    const failing = Object.assign(Object.create(qi), {
      sequelize: Object.assign(Object.create(qi.sequelize), { query: async () => { throw new Error('disk I/O error') } })
    })

    await expect(load().migration.up(failing, sandbox.db.tenant)).rejects.toThrow('disk I/O error')
  })
})
