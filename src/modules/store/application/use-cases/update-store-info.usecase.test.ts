import {
 type CategoryLookupPort, type LocationLookupPort,UpdateStoreInfoUseCase
} from './update-store-info.usecase'

const makeRepo = () => ({ update: jest.fn().mockResolvedValue({ idStore: 's1' }) })
const locations: LocationLookupPort = {
  country: async (cId) => (cId === 'co' ? { cId: 'co' } : null),
  department: async (dId) => (dId === 'ant' ? { dId: 'uuid-ant', code_dId: 'ant', cId: 'co' } : dId === 'other' ? { dId: 'other', code_dId: 'other', cId: 'mx' } : null),
  city: async (ctId) => (ctId === 'med' ? { ctId: 'med', dId: 'ant' } : null)
}
const categories: CategoryLookupPort = {
  execute: async (id) => (id === 'pizza' ? { cState: 1 } : id === 'old' ? { cState: 0 } : null)
}
const setup = () => {
  const tenant = makeRepo()
  const publicRepo = makeRepo()
  const useCase = new UpdateStoreInfoUseCase(tenant as never, publicRepo as never, locations, categories)

  return { tenant, publicRepo, useCase }
}

describe('UpdateStoreInfoUseCase', () => {
  it('writes only the sent fields, trimmed, in the tenant and the public copy', async () => {
    const { tenant, publicRepo, useCase } = setup()
    const result = await useCase.execute('s1', { storeName: '  Remo comidas ', storePhone: '+57 301 4548087', siteWeb: '' })

    expect(result.success).toBe(true)
    const expected = { storeName: 'Remo comidas', storePhone: '+57 301 4548087', siteWeb: null }

    expect(tenant.update).toHaveBeenCalledWith('s1', expected)
    expect(publicRepo.update).toHaveBeenCalledWith('s1', expected)
  })

  it('rejects invalid values and writes nothing', async () => {
    const { tenant, useCase } = setup()
    const result = await useCase.execute('s1', {
      storeName: 'R', emailStore: 'no-mail', storePhone: '12', siteWeb: 'not a url', deliveryTimeMinutes: 90
    })

    expect(result.success).toBe(false)
    expect(result.errors?.map(e => e.path[0]).sort()).toEqual(['deliveryTimeMinutes', 'emailStore', 'siteWeb', 'storeName', 'storePhone'])
    expect(tenant.update).not.toHaveBeenCalled()
  })

  it('accepts a consistent location and rejects a city from another department', async () => {
    const { useCase, tenant } = setup()

    await expect(useCase.execute('s1', { cId: 'co', dId: 'ant', ctId: 'med' })).resolves.toMatchObject({ success: true })
    expect(tenant.update).toHaveBeenCalledWith('s1', { cId: 'co', dId: 'ant', ctId: 'med' })

    await expect(useCase.execute('s1', { cId: 'co', dId: 'other', ctId: 'med' })).resolves.toMatchObject({ success: false })
    await expect(useCase.execute('s1', { ctId: 'med' })).resolves.toMatchObject({ success: false })
  })

  it('changes the category in both copies and rejects unknown, inactive or empty ones', async () => {
    const { useCase, tenant, publicRepo } = setup()

    await expect(useCase.execute('s1', { catStore: 'pizza' })).resolves.toMatchObject({ success: true })
    expect(tenant.update).toHaveBeenCalledWith('s1', { catStore: 'pizza' })
    expect(publicRepo.update).toHaveBeenCalledWith('s1', { catStore: 'pizza' })

    tenant.update.mockClear()
    for (const catStore of ['nope', 'old', '', null]) {
      await expect(useCase.execute('s1', { catStore })).resolves.toMatchObject({ success: false, errors: [{ path: ['catStore'] }] })
    }
    expect(tenant.update).not.toHaveBeenCalled()
  })

  it('requires an active store and at least one change', async () => {
    const { useCase } = setup()

    await expect(useCase.execute('', { storeName: 'Remo' })).resolves.toMatchObject({ success: false })
    await expect(useCase.execute('s1', {})).resolves.toMatchObject({ success: false, message: 'No hay cambios para guardar.' })
  })

  it('a repository failure is reported, not thrown', async () => {
    const { tenant, useCase } = setup()

    tenant.update.mockRejectedValueOnce(new Error('db down'))
    await expect(useCase.execute('s1', { storeName: 'Remo comidas' })).resolves.toMatchObject({ success: false })
  })
})
