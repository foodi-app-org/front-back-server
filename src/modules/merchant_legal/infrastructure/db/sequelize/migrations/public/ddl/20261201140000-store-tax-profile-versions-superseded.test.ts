/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261201140000-store-tax-profile-versions-superseded'

const fakeQi = (columns: Record<string, unknown> | null) => {
  const addColumn = jest.fn(async () => undefined)
  const describeTable = jest.fn(async () => {
    if (!columns) throw new Error('no table')

    return columns
  })

  return { qi: { describeTable, addColumn } as unknown as QueryInterface, addColumn }
}

describe('migración store_tax_profile_versions supersededAt/supersededBy (H5)', () => {
  it('agrega ambas columnas nullable si faltan', async () => {
    const { qi, addColumn } = fakeQi({ stpvId: {}, effectiveFrom: {} })

    await up(qi, 'public')
    const table = { tableName: 'store_tax_profile_versions', schema: 'public' }

    expect(addColumn).toHaveBeenCalledWith(table, 'supersededAt', expect.objectContaining({ allowNull: true }))
    expect(addColumn).toHaveBeenCalledWith(table, 'supersededBy', expect.objectContaining({ allowNull: true }))
  })

  it('es idempotente: con las columnas creadas no hace nada', async () => {
    const { qi, addColumn } = fakeQi({ stpvId: {}, supersededAt: {}, supersededBy: {} })

    await up(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
  })

  it('sin tabla no hace nada (la crea la migración anterior con el modelo completo)', async () => {
    const { qi, addColumn } = fakeQi(null)

    await up(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
  })

  it('down es forward-only', async () => {
    await expect(down()).rejects.toThrow('FORWARD_ONLY')
  })
})
