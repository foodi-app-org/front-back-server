/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261130160000-sale-delivery-tax'

const fakeQi = (tables: Record<string, Record<string, unknown>>) => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error(`No description found for "${tableName}" table`)

    return tables[tableName]
  })

  return { qi: { describeTable, addColumn, removeColumn } as unknown as QueryInterface, addColumn, removeColumn }
}

describe('migración impuesto del domicilio (H5)', () => {
  it('agrega taxDeliveryTotal y taxDeliveryCode nullable en orders_statuses', async () => {
    const { qi, addColumn } = fakeQi({ orders_statuses: { stPId: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledTimes(2)
    for (const column of ['taxDeliveryTotal', 'taxDeliveryCode']) {
      expect(addColumn).toHaveBeenCalledWith({ tableName: 'orders_statuses', schema: 'tenant_a' }, column, expect.objectContaining({ allowNull: true }))
    }
  })

  it('idempotente; public y tabla ausente no se tocan; down quita solo lo presente', async () => {
    const present = fakeQi({ orders_statuses: { taxDeliveryTotal: {}, taxDeliveryCode: {} } })

    await up(present.qi, 'tenant_a')
    expect(present.addColumn).not.toHaveBeenCalled()
    const missing = fakeQi({})

    await up(missing.qi, 'tenant_a')
    await up(missing.qi, 'public')
    expect(missing.addColumn).not.toHaveBeenCalled()
    const partial = fakeQi({ orders_statuses: { taxDeliveryTotal: {} } })

    await down(partial.qi, 'tenant_a')
    expect(partial.removeColumn).toHaveBeenCalledTimes(1)
    expect(partial.removeColumn).toHaveBeenCalledWith(expect.anything(), 'taxDeliveryTotal')
  })
})
