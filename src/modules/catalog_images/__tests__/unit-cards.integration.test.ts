/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'unit-cards-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('catalogUnitCards — portada y SKU por lote (SQLite)', () => {
  beforeAll(async () => {
    await sandbox.setup()
    const { models: orm, tenant } = sandbox.db

    await orm.Product.schema(tenant).create({ pId: 'uc-agua', pName: 'Agua', pCode: 'SKU-1', pState: 1, sTateLogistic: 1, ProPrice: 1000, ProImage: 'agua.webp' } as never)
    await orm.ProductExtra.schema(tenant).create({ exPid: 'uc-queso', pId: 'uc-agua', idStore: STORE, extraName: 'Queso', extraPrice: 500, exState: 1, extraImage: 'queso.webp' } as never)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('devuelve productos y complementos, y omite los que no existen', async () => {
    const { SequelizeCatalogImageRepository } = await import('../infrastructure/repositories/sequelize-catalog-image.repository')
    const cards = await new SequelizeCatalogImageRepository(sandbox.db.tenant, STORE).findUnitCards(['uc-agua', 'uc-nada'], ['uc-queso'])

    expect(cards).toEqual([
      { unitType: 'PRODUCT', unitId: 'uc-agua', image: 'agua.webp', sku: 'SKU-1' },
      { unitType: 'EXTRA', unitId: 'uc-queso', image: 'queso.webp', sku: null }
    ])
  })
})
