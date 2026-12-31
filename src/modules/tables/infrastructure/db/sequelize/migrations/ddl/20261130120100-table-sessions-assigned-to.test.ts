/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down } from './20261130120100-table-sessions-assigned-to'

describe('migración assignedTo: down idempotente', () => {
  const fakeQi = (describe: () => Promise<Record<string, unknown>>) => {
    const removeColumn = jest.fn(async () => undefined)

    return { qi: { describeTable: jest.fn(describe), removeColumn } as unknown as QueryInterface, removeColumn }
  }

  it('quita la columna solo si existe', async () => {
    const present = fakeQi(async () => ({ sessionId: {}, assignedTo: {} }))

    await down(present.qi, 'tenant_a')
    expect(present.removeColumn).toHaveBeenCalledWith({ tableName: 'table_sessions', schema: 'tenant_a' }, 'assignedTo')

    const absent = fakeQi(async () => ({ sessionId: {} }))

    await down(absent.qi, 'tenant_a')
    expect(absent.removeColumn).not.toHaveBeenCalled()
  })

  it('sin tabla (o en public) no hace nada', async () => {
    const missing = fakeQi(async () => { throw new Error('no table') })

    await expect(down(missing.qi, 'tenant_a')).resolves.toBeUndefined()
    expect(missing.removeColumn).not.toHaveBeenCalled()
    const pub = fakeQi(async () => ({ assignedTo: {} }))

    await down(pub.qi, 'public')
    expect(pub.removeColumn).not.toHaveBeenCalled()
  })
})
