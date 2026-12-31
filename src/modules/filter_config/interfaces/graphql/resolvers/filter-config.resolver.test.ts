const getAll = jest.fn(async (_idStore: string | null) => [])
const getOne = jest.fn()
const create = jest.fn(async (input: unknown) => input)

jest.mock('../../../infrastructure/services', () => ({
  Services: { getAll: { execute: getAll }, getOne: { execute: getOne }, create: { execute: create } }
}))
jest.mock('../../../../category_products/main/factories/category_products-services.factory', () => ({ CategoryProductRepositoryServicesTenantFactory: jest.fn() }))

import { filterConfigResolvers } from './filter-config.resolver'

type AnyResolver = (...args: unknown[]) => Promise<unknown>
const query = filterConfigResolvers.Query as unknown as Record<string, AnyResolver>
const mutation = filterConfigResolvers.Mutation as unknown as Record<string, AnyResolver>
const context = { restaurant: 'store-a' }

describe('filtros: solo el comercio activo', () => {
  beforeEach(() => { jest.clearAllMocks() })

  it('lee los del comercio activo aunque se pida otro', async () => {
    await query.filterConfigs({}, { idStore: 'store-b' }, context)
    expect(getAll).toHaveBeenCalledWith('store-a')
  })

  it('no entrega por id la configuración de otro comercio; la general sí', async () => {
    getOne.mockResolvedValueOnce({ id: '1', idStore: 'store-b', filterTabs: [] })
    expect(await query.filterConfig({}, { id: '1' }, context)).toBeNull()
    getOne.mockResolvedValueOnce({ id: '2', idStore: null, filterTabs: [] })
    expect(await query.filterConfig({}, { id: '2' }, context)).toMatchObject({ id: '2' })
  })

  it('no crea configuraciones de otro comercio ni generales', async () => {
    await expect(mutation.createFilterConfig({}, { input: { idStore: 'store-b', filterTabs: [] } }, context)).rejects.toThrow('No tienes acceso')
    await expect(mutation.createFilterConfig({}, { input: { filterTabs: [] } }, {})).rejects.toThrow('No tienes acceso')
    expect(create).not.toHaveBeenCalled()
    await mutation.createFilterConfig({}, { input: { filterTabs: [] } }, context)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ idStore: 'store-a' }))
  })
})
