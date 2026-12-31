/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261130130000-add-tax-fields-to-products'

const fakeQi = (tables: Record<string, Record<string, unknown>>) => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error('no table')

    return tables[tableName]
  })

  return { qi: { describeTable, addColumn, removeColumn } as unknown as QueryInterface, addColumn, removeColumn }
}

describe('migración taxCode/priceIncludesTax en productos', () => {
  it('agrega ambas columnas nullable en product_models y product_models_sold', async () => {
    const { qi, addColumn } = fakeQi({ product_models: { pId: {} }, product_models_sold: { pId: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledTimes(4)
    for (const tableName of ['product_models', 'product_models_sold']) {
      expect(addColumn).toHaveBeenCalledWith({ tableName, schema: 'tenant_a' }, 'taxCode', expect.objectContaining({ allowNull: true }))
      expect(addColumn).toHaveBeenCalledWith({ tableName, schema: 'tenant_a' }, 'priceIncludesTax', expect.objectContaining({ allowNull: true }))
    }
  })

  it('es idempotente: no agrega columnas existentes ni falla sin tabla', async () => {
    const { qi, addColumn } = fakeQi({ product_models: { pId: {}, taxCode: {}, priceIncludesTax: {} } })

    await expect(up(qi, 'tenant_a')).resolves.toBeUndefined()
    expect(addColumn).not.toHaveBeenCalled()
  })

  it('agrega solo la columna faltante', async () => {
    const { qi, addColumn } = fakeQi({ product_models: { taxCode: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledTimes(1)
    expect(addColumn).toHaveBeenCalledWith({ tableName: 'product_models', schema: 'tenant_a' }, 'priceIncludesTax', expect.anything())
  })

  it('public no se toca', async () => {
    const { qi, addColumn, removeColumn } = fakeQi({ product_models: {} })

    await up(qi, 'public')
    await down(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
    expect(removeColumn).not.toHaveBeenCalled()
  })

  it('down quita solo las columnas presentes', async () => {
    const { qi, removeColumn } = fakeQi({ product_models: { taxCode: {} } })

    await down(qi, 'tenant_a')
    expect(removeColumn).toHaveBeenCalledTimes(1)
    expect(removeColumn).toHaveBeenCalledWith({ tableName: 'product_models', schema: 'tenant_a' }, 'taxCode')
  })
})
