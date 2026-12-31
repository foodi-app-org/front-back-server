/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Activar/desactivar el control de stock sobre un tenant real en SQLite:
 * el cambio queda en el kardex como ADJUST y la conexión usa WAL.
 */
const STORE = 'store-manage-stock-it'
const owner = { id: 'owner-1' }
const sandbox = createTenantSandbox(STORE, owner)

jest.setTimeout(120_000)

describe('updateProductManageStock — integración SQLite', () => {
  let productId: string
  const repo = () => {
    const { SequelizeStockRepository } = require('../infrastructure/repositories/sequelize.controller.repository')

    return new SequelizeStockRepository(sandbox.db.tenant)
  }
  const kardex = async () => (await sandbox.db.models.StockHistory.schema(sandbox.db.tenant).findAll({
    where: { pId: productId }, order: [['createdAt', 'ASC']], raw: true
  })).map((r: any) => ({ delta: Number(r.delta), type: r.type, meta: JSON.parse(r.meta) }))

  beforeAll(async () => {
    await sandbox.setup()
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Gaseosa', pCode: 'GAS-1', ProPrice: 3000, pState: 1, idStore: STORE, manageStock: true, stock: 7
    })

    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  it('la conexión SQLite usa WAL y busy_timeout', async () => {
    const sequelize = sandbox.db.connect()
    const [mode] = await sequelize.query('PRAGMA journal_mode;', { plain: false, raw: true, type: 'SELECT' })
    const [timeout] = await sequelize.query('PRAGMA busy_timeout;', { plain: false, raw: true, type: 'SELECT' })

    expect(String(Object.values(mode as object)[0]).toLowerCase()).toBe('wal')
    expect(Number(Object.values(timeout as object)[0])).toBeGreaterThan(0)
  })

  it('desactivar guarda el stock en previousStock y deja un ADJUST negativo', async () => {
    const result = await repo().updateProductManageStock(productId, false)

    expect(result).toEqual({ pId: productId, manageStock: false, stock: 0, previousStock: 7 })
    expect(await kardex()).toEqual([
      { delta: -7, type: 'ADJUST', meta: { reason: 'manage-stock-disabled', previous: 7, target: 0 } }
    ])
  })

  it('reactivar restaura el stock y deja un ADJUST positivo', async () => {
    const result = await repo().updateProductManageStock(productId, true)

    expect(result).toMatchObject({ manageStock: true, stock: 7 })
    const rows = await kardex()

    expect(rows).toHaveLength(2)
    expect(rows[1]).toEqual({ delta: 7, type: 'ADJUST', meta: { reason: 'manage-stock-enabled', previous: 0, target: 7 } })
  })

  it('repetir el mismo estado no escribe en el kardex', async () => {
    await repo().updateProductManageStock(productId, true)
    expect(await kardex()).toHaveLength(2)
  })

  it('un producto inexistente devuelve null sin escribir', async () => {
    expect(await repo().updateProductManageStock('00000000-0000-0000-0000-000000000000', false)).toBeNull()
  })
})
