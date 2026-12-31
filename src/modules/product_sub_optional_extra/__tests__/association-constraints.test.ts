/** @jest-environment node */
import { QueryTypes } from 'sequelize'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const sandbox = createTenantSandbox('assoc-constraints', { id: 'owner-1' })

jest.setTimeout(120_000)

/**
 * Regresión: las asociaciones de opcionales no deben inyectar una FK en el objeto de columnas que usan las
 * migraciones DDL (creaba `exCodeOptionExtra -> public.products_optional_extras(code)` en los comercios nuevos).
 */
describe('asociaciones de sub-opcionales', () => {
  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  it('tras registrar las asociaciones del repositorio real, el DDL de la tabla no referencia public.products_optional_extras', async () => {
    const { SequelizeProductOptionalExtraRepository } = await import('../../product_optional_extra/infrastructure/repositories/sequelize.controller.repository')

    // Registra las asociaciones (se declaran antes de consultar; la consulta puede fallar en un tenant vacío).
    await new SequelizeProductOptionalExtraRepository(sandbox.db.tenant).getAllProductOptionalByProductId('sin-producto').catch(() => null)
    expect(sandbox.db.models.ProductOptionalExtra.associations.ExtProductFoodsSubOptionalAll).toBeDefined()

    // El DDL que genera Sequelize a partir de los modelos YA asociados.
    const schema = 'assoc_check'

    await sandbox.db.models.ProductSubOptionalExtra.schema(schema).sync({ force: true })
    const rows = await sandbox.db.connect().query(`PRAGMA foreign_key_list('${schema}.products_sub_optional_extras')`, { type: QueryTypes.SELECT }) as Array<{ table: string }>

    expect(rows.map(row => row.table)).not.toContain('public.products_optional_extras')
  })

  it('el repositorio declara ambas asociaciones con constraints: false', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(require.resolve('../../product_optional_extra/infrastructure/repositories/sequelize.controller.repository'), 'utf8')
    const blocks = source.match(/foreignKey: 'exCodeOptionExtra'[\s\S]*?\}\)/g) ?? []

    expect(blocks).toHaveLength(2)
    for (const block of blocks) expect(block).toContain('constraints: false')
  })
})
