/** @jest-environment node */
import * as category from '@modules/category_products/infrastructure/db/sequelize/migrations/ddl/20261201130000-add-tax-fields-to-category-products'
import * as products from '@modules/products/infrastructure/db/sequelize/migrations/ddl/20261201130000-add-item-type-and-activity-to-products'
import * as saleTaxLines from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201130000-add-ea-id-to-sale-tax-lines'
import type { QueryInterface } from 'sequelize'

const fakeQi = (tables: Record<string, Record<string, unknown>>) => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error('no table')

    return tables[tableName]
  })

  return { qi: { describeTable, addColumn, removeColumn } as unknown as QueryInterface, addColumn, removeColumn }
}
const cases: Array<[string, typeof category, Record<string, string[]>]> = [
  ['category_products taxCode/eaId (R5.01)', category, { category_products: ['taxCode', 'eaId'] }],
  ['products itemType + sold eaId (R5.04/R5.07)', products, { product_models: ['itemType'], product_models_sold: ['itemType', 'eaId'] }],
  ['sale_tax_lines eaId (R5.04)', saleTaxLines, { sale_tax_lines: ['eaId'] }]
]

describe.each(cases)('migración %s', (_name, migration, expected) => {
  const empty = () => Object.fromEntries(Object.keys(expected).map(table => [table, { id: {} }]))
  const full = () => Object.fromEntries(Object.entries(expected).map(([table, cols]) => [table, Object.fromEntries(cols.map(c => [c, {}]))]))

  it('agrega cada columna nullable en su tabla', async () => {
    const { qi, addColumn } = fakeQi(empty())

    await migration.up(qi, 'tenant_a')
    const total = Object.values(expected).reduce((n, cols) => n + cols.length, 0)

    expect(addColumn).toHaveBeenCalledTimes(total)
    for (const [tableName, cols] of Object.entries(expected)) {
      for (const col of cols) {
        expect(addColumn).toHaveBeenCalledWith({ tableName, schema: 'tenant_a' }, col, expect.objectContaining({ allowNull: true }))
      }
    }
  })

  it('idempotente: columnas presentes o tabla inexistente → no hace nada', async () => {
    const present = fakeQi(full())

    await migration.up(present.qi, 'tenant_a')
    expect(present.addColumn).not.toHaveBeenCalled()
    const missing = fakeQi({})

    await expect(migration.up(missing.qi, 'tenant_a')).resolves.toBeUndefined()
    expect(missing.addColumn).not.toHaveBeenCalled()
  })

  it('public no se toca; down quita solo las presentes', async () => {
    const pub = fakeQi(empty())

    await migration.up(pub.qi, 'public')
    await migration.down(pub.qi, 'public')
    expect(pub.addColumn).not.toHaveBeenCalled()
    expect(pub.removeColumn).not.toHaveBeenCalled()
    const { qi, removeColumn } = fakeQi(full())

    await migration.down(qi, 'tenant_a')
    expect(removeColumn).toHaveBeenCalledTimes(Object.values(expected).reduce((n, cols) => n + cols.length, 0))
  })
})
