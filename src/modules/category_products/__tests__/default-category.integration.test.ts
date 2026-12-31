/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { up } from '../infrastructure/db/sequelize/migrations/dml/20261229120000-default-category'

/** Con qué categorías nace un comercio, y que uno existente no cambia. */
const STORE = 'default-category-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Categorías iniciales de un comercio — integración SQLite', () => {
  const Category = () => sandbox.db.models.CategoryProduct.schema(sandbox.db.tenant)
  const names = async (): Promise<string[]> =>
    (await Category().findAll({ attributes: ['pName'], order: [['pName', 'ASC']], raw: true }) as unknown as Array<{ pName: string }>).map(row => row.pName)
  const run = async () => { await up(sandbox.db.connect().getQueryInterface(), sandbox.db.tenant) }

  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  it('un comercio nuevo nace solo con «General», sin categorías inventadas', async () => {
    expect(await names()).toEqual(['General'])
  })

  it('repetirla no duplica', async () => {
    await run()
    expect(await names()).toEqual(['General'])
  })

  it('un comercio con categorías propias, aunque estén archivadas, queda igual', async () => {
    await Category().destroy({ where: {} })
    await Category().create({ carProId: 'propia', idStore: STORE, pName: 'Granos', pState: -1 } as never)
    await run()
    expect(await names()).toEqual(['Granos'])
  })
})
