/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261201100000-create-product-tax-changes'

const fakeQi = (existing: boolean, indexes: Array<{ name: string }> = []) => {
  const createTable = jest.fn(async () => undefined)
  const addIndex = jest.fn(async () => undefined)
  const showIndex = jest.fn(async () => indexes)
  const describeTable = jest.fn(async () => { if (!existing) throw new Error('no table')

 return {} })

  return { qi: { describeTable, createTable, addIndex, showIndex } as unknown as QueryInterface, createTable, addIndex }
}

describe('migración product_tax_changes (R2.07)', () => {
  it('crea la tabla por tenant con anterior, nuevo, actor y origen', async () => {
    const { qi, createTable, addIndex } = fakeQi(false)

    await up(qi, 'tenant_a')
    expect(createTable).toHaveBeenCalledWith({ tableName: 'product_tax_changes', schema: 'tenant_a' }, expect.objectContaining({
      pId: expect.anything(), field: expect.anything(), previousValue: expect.anything(), nextValue: expect.anything(),
      actorId: expect.anything(), source: expect.anything(), createdAt: expect.anything()
    }))
    expect(addIndex).toHaveBeenCalledTimes(1)
  })

  it('repara el índice si la tabla existe sin él (caída a mitad de migración)', async () => {
    const broken = fakeQi(true, [{ name: 'PRIMARY' }])

    await up(broken.qi, 'tenant_a')
    expect(broken.createTable).not.toHaveBeenCalled()
    expect(broken.addIndex).toHaveBeenCalledWith({ tableName: 'product_tax_changes', schema: 'tenant_a' }, ['pId', 'createdAt'], expect.anything())
  })

  it('es idempotente y no toca public', async () => {
    const first = fakeQi(false)

    await up(first.qi, 'tenant_a')
    const ix = (first.addIndex.mock.calls[0] as unknown[])[2] as { name: string }
    const present = fakeQi(true, [{ name: ix.name }])

    await up(present.qi, 'tenant_a')
    expect(present.createTable).not.toHaveBeenCalled()
    expect(present.addIndex).not.toHaveBeenCalled()
    const pub = fakeQi(false)

    await up(pub.qi, 'public')
    expect(pub.createTable).not.toHaveBeenCalled()
  })

  it('down es forward-only', async () => {
    await expect(down()).rejects.toThrow('FORWARD_ONLY')
  })
})
