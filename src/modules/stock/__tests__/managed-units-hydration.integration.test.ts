/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Vista "Existencias" (getManagedUnitsInStock): la página paginada en la base se completa por lote
 * con la fila de producto (ProductFood), métricas, etiqueta y el dueño de cada complemento,
 * sin consultas por fila, y sin cambiar filtro, orden ni paginación.
 */
const STORE = 'managed-units-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Unidades gestionadas — hidratación por lote (SQLite)', () => {
  let SequelizeStockRepository: typeof import('../infrastructure/repositories/sequelize.controller.repository').SequelizeStockRepository
  let hydrateManagedUnits: typeof import('../infrastructure/repositories/managed-units-hydration').hydrateManagedUnits
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const exec = async (sql: string) => { await sandbox.db.connect().query(sql) }
  const ALL = { product: true, tags: true, ownerName: true, metrics: { sold: true, extras: true, availability: true } }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ SequelizeStockRepository } = await import('../infrastructure/repositories/sequelize.controller.repository'))
    ;({ hydrateManagedUnits } = await import('../infrastructure/repositories/managed-units-hydration'))
    const { models: orm, tenant } = sandbox.db

    for (const t of ['products_extras', 'product_models']) await exec(`DELETE FROM ${table(t)}`)
    const product = (pId: string, stock: number, extra: Record<string, unknown> = {}) => orm.Product.schema(tenant).create({ pId, pName: pId, pCode: `SKU-${pId}`, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock, manageStock: true, ...extra } as never)

    await product('agua', 23, { ProImage: 'agua.png', ProBarCode: '7701', ProDescuento: 1500, minStock: 1, maxStock: 5, ProDescription: 'Botella' })
    await product('sin-stock', 0)
    await product('sin-control', 9, { manageStock: false })
    await orm.ProductExtra.schema(tenant).create({
      exPid: 'ex-queso', pId: 'agua', idStore: STORE, extraName: 'Queso', extraPrice: 500, exState: 1, manageStock: true, stock: 4, extraImage: 'queso.png'
    } as never)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('mantiene el filtro de inventario y expone imagen, actualización y dueño', async () => {
    const page = await new SequelizeStockRepository(sandbox.db.tenant).findManagedUnitsInStock({ page: 1, pageSize: 50 })

    expect(page.pagination.totalRecords).toBe(2)
    expect(page.data.map(row => `${row.kind}:${row.id}`)).toEqual(['EXTRA:ex-queso', 'PRODUCT:agua'])
    expect(page.data[0]).toMatchObject({ image: 'queso.png', ownerId: 'agua' })
    expect(page.data[1]).toMatchObject({ image: 'agua.png', ownerId: null })
    expect(page.data[1].updatedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/))
  })

  it('hidrata productos y dueños de complementos solo para la página', async () => {
    const page = await new SequelizeStockRepository(sandbox.db.tenant).findManagedUnitsInStock({ page: 1, pageSize: 50 })
    const rows = await hydrateManagedUnits(sandbox.db.tenant, STORE, page.data, ALL)
    const extra = rows.find(row => row.kind === 'EXTRA')
    const product = rows.find(row => row.kind === 'PRODUCT')

    expect(extra).toMatchObject({ product: null, ownerName: 'agua' })
    expect(product?.product).toMatchObject({
      pId: 'agua', pCode: 'SKU-agua', ProBarCode: '7701', ProDescuento: 1500, maxStock: 5, minStock: 1,
      ProDescription: 'Botella', totalSold: 0, extrasCount: 1, getAllAvailableProduct: [], getOneTags: null
    })
  })

  it('sin selección no consulta nada adicional', async () => {
    const page = await new SequelizeStockRepository(sandbox.db.tenant).findManagedUnitsInStock({ page: 1, pageSize: 50 })
    const rows = await hydrateManagedUnits(sandbox.db.tenant, STORE, page.data, {
      product: false, tags: false, ownerName: false, metrics: { sold: false, extras: false, availability: false }
    })

    expect(rows.every(row => row.product === null && row.ownerName === null)).toBe(true)
  })
})
