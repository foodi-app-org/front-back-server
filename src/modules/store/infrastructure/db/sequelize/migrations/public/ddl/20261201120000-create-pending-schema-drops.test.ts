/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261201120000-create-pending-schema-drops'

const fakeQi = (existing: boolean, indexes: Array<{ name: string }> = []) => {
  const createTable = jest.fn(async () => undefined)
  const addIndex = jest.fn(async () => undefined)
  const showIndex = jest.fn(async () => indexes)
  const describeTable = jest.fn(async () => { if (!existing) throw new Error('no table')

 return {} })

  return { qi: { describeTable, createTable, addIndex, showIndex } as unknown as QueryInterface, createTable, addIndex }
}

describe('migración pública pending_schema_drops (D6)', () => {
  it('crea tabla e índice único por tenant', async () => {
    const { qi, createTable, addIndex } = fakeQi(false)

    await up(qi)
    expect(createTable).toHaveBeenCalledWith({ tableName: 'pending_schema_drops', schema: 'public' }, expect.objectContaining({ tenantName: expect.anything(), lastError: expect.anything() }))
    expect(addIndex).toHaveBeenCalledWith(expect.anything(), ['tenantName'], expect.objectContaining({ unique: true }))
  })
  it('idempotente; repara el índice si falta', async () => {
    const ok = fakeQi(true, [{ name: 'pending_schema_drops_tenant_unique' }])

    await up(ok.qi)
    expect(ok.createTable).not.toHaveBeenCalled()
    expect(ok.addIndex).not.toHaveBeenCalled()
    const broken = fakeQi(true)

    await up(broken.qi)
    expect(broken.addIndex).toHaveBeenCalledTimes(1)
  })
  it('down es forward-only', async () => {
    await expect(down()).rejects.toThrow('FORWARD_ONLY')
  })
})
