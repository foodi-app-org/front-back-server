/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261130150000-refund-tax-split'

const fakeQi = (tables: Record<string, Record<string, unknown>>) => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error(`No description found for "${tableName}" table`)

    return tables[tableName]
  })

  return { qi: { describeTable, addColumn, removeColumn } as unknown as QueryInterface, addColumn, removeColumn }
}
const ITEMS = ['taxCode', 'taxRate', 'taxBaseMinor', 'taxAmountMinor']

describe('migración reparto fiscal de devoluciones (TAX-2.5)', () => {
  it('agrega columnas nullable a sale_refunds y sale_refund_items', async () => {
    const { qi, addColumn } = fakeQi({ sale_refunds: { id: {} }, sale_refund_items: { id: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledTimes(1 + ITEMS.length)
    expect(addColumn).toHaveBeenCalledWith({ tableName: 'sale_refunds', schema: 'tenant_a' }, 'taxEngineVersion', expect.objectContaining({ allowNull: true }))
    for (const column of ITEMS) {
      expect(addColumn).toHaveBeenCalledWith({ tableName: 'sale_refund_items', schema: 'tenant_a' }, column, expect.objectContaining({ allowNull: true }))
    }
  })

  it('idempotente: columnas existentes o tablas ausentes → nada', async () => {
    const done = fakeQi({ sale_refunds: { taxEngineVersion: {} }, sale_refund_items: Object.fromEntries(ITEMS.map(c => [c, {}])) })

    await up(done.qi, 'tenant_a')
    expect(done.addColumn).not.toHaveBeenCalled()
    const empty = fakeQi({})

    await up(empty.qi, 'tenant_a')
    expect(empty.addColumn).not.toHaveBeenCalled()
  })

  it('public no se toca; down quita solo lo presente', async () => {
    const { qi, addColumn, removeColumn } = fakeQi({ sale_refunds: { taxEngineVersion: {} }, sale_refund_items: { taxCode: {} } })

    await up(qi, 'public')
    await down(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
    expect(removeColumn).not.toHaveBeenCalled()
    await down(qi, 'tenant_a')
    expect(removeColumn.mock.calls.map(call => (call as unknown[])[1])).toEqual(['taxEngineVersion', 'taxCode'])
  })
})
