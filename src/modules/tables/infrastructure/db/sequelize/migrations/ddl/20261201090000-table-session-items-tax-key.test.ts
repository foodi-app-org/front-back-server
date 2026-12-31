/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261201090000-table-session-items-tax-key'

const fakeQi = (tables: Record<string, Record<string, unknown>>) => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error(`No description found for "${tableName}" table`)

    return tables[tableName]
  })

  return { qi: { describeTable, addColumn, removeColumn } as unknown as QueryInterface, addColumn, removeColumn }
}

describe('migración taxKey en líneas de mesa (TBL-2)', () => {
  it('agrega taxKey nullable por tenant', async () => {
    const { qi, addColumn } = fakeQi({ table_session_items: { itemId: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledWith({ tableName: 'table_session_items', schema: 'tenant_a' }, 'taxKey', expect.objectContaining({ allowNull: true }))
  })

  it('idempotente; public y tabla ausente no se tocan; down quita solo lo presente', async () => {
    const present = fakeQi({ table_session_items: { taxKey: {} } })

    await up(present.qi, 'tenant_a')
    expect(present.addColumn).not.toHaveBeenCalled()
    const missing = fakeQi({})

    await up(missing.qi, 'tenant_a')
    await up(missing.qi, 'public')
    expect(missing.addColumn).not.toHaveBeenCalled()
    await down(present.qi, 'tenant_a')
    expect(present.removeColumn).toHaveBeenCalledWith({ tableName: 'table_session_items', schema: 'tenant_a' }, 'taxKey')
    const absent = fakeQi({ table_session_items: { itemId: {} } })

    await down(absent.qi, 'tenant_a')
    expect(absent.removeColumn).not.toHaveBeenCalled()
  })
})
