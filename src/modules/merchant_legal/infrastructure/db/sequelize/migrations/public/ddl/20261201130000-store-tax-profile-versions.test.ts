/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import {
 down, STORE_TAX_PROFILE_VERSIONS_INDEX, up
} from './20261201130000-store-tax-profile-versions'

const fakeQi = (tables: Record<string, Record<string, unknown>>, indexes: Array<{ name: string }> = []) => {
  const createTable = jest.fn(async () => undefined)
  const addColumn = jest.fn(async () => undefined)
  const addIndex = jest.fn(async () => undefined)
  const showIndex = jest.fn(async () => indexes)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error('no table')

    return tables[tableName]
  })

  return { qi: { describeTable, createTable, addColumn, addIndex, showIndex } as unknown as QueryInterface, createTable, addColumn, addIndex }
}

describe('migración store_tax_profile_versions (R4.04/R4.06/R4.13)', () => {
  it('agrega isFranchise/tradeName y crea la tabla de versiones con vigencia, actor, motivo y snapshot', async () => {
    const { qi, createTable, addColumn, addIndex } = fakeQi({ store_legal_profiles: { taxRegime: {} } })

    await up(qi, 'public')
    expect(addColumn).toHaveBeenCalledWith({ tableName: 'store_legal_profiles', schema: 'public' }, 'isFranchise', expect.objectContaining({ allowNull: false, defaultValue: false }))
    expect(addColumn).toHaveBeenCalledWith({ tableName: 'store_legal_profiles', schema: 'public' }, 'tradeName', expect.anything())
    expect(createTable).toHaveBeenCalledWith({ tableName: 'store_tax_profile_versions', schema: 'public' }, expect.objectContaining({
      idStore: expect.anything(), effectiveFrom: expect.anything(), actorId: expect.anything(), reason: expect.anything(), snapshot: expect.anything()
    }))
    expect(addIndex).toHaveBeenCalledWith(expect.anything(), ['idStore', 'effectiveFrom'], { name: STORE_TAX_PROFILE_VERSIONS_INDEX })
  })

  it('es idempotente: con todo creado no hace nada', async () => {
    const present = fakeQi({
      store_legal_profiles: { taxRegime: {}, isFranchise: {}, tradeName: {} },
      store_tax_profile_versions: { stpvId: {} }
    }, [{ name: STORE_TAX_PROFILE_VERSIONS_INDEX }])

    await up(present.qi, 'public')
    expect(present.addColumn).not.toHaveBeenCalled()
    expect(present.createTable).not.toHaveBeenCalled()
    expect(present.addIndex).not.toHaveBeenCalled()
  })

  it('repara el índice si la tabla existe sin él', async () => {
    const broken = fakeQi({ store_legal_profiles: { isFranchise: {}, tradeName: {} }, store_tax_profile_versions: {} })

    await up(broken.qi, 'public')
    expect(broken.createTable).not.toHaveBeenCalled()
    expect(broken.addIndex).toHaveBeenCalledTimes(1)
  })

  it('down es forward-only', async () => {
    await expect(down()).rejects.toThrow('FORWARD_ONLY')
  })
})
