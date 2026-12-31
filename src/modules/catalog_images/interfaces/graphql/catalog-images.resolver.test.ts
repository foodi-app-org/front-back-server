/** @jest-environment node */
import type { GraphQLContext } from '../../../../shared/types/context'
import { CatalogImagesServiceFactory } from '../../main/catalog-images.factory'
import { catalogImagesResolvers } from './catalog-images.resolver'

jest.mock('../../main/catalog-images.factory', () => ({ CatalogImagesServiceFactory: jest.fn() }))
jest.mock('@modules/stock/infrastructure/outbox/inventory-outbox.relay', () => ({ publishCatalogUpdated: jest.fn() }))

const factory = CatalogImagesServiceFactory as jest.Mock
const units = [{ unitType: 'PRODUCT' as const, unitId: 'p1' }]
const cards = [{ ...units[0], image: 'p1.webp', sku: 'SKU-1' }]
const unitCards = jest.fn()
const query = (context: unknown) =>
  catalogImagesResolvers.Query.catalogUnitCards(null, { units }, context as GraphQLContext)

describe('catalogUnitCards (resolver)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    unitCards.mockResolvedValue(cards)
    factory.mockReturnValue({ unitCards })
  })

  it('consulta las unidades en la tienda del contexto', async () => {
    await expect(query({ restaurant: 'store-1', User: { id: 'u1' } })).resolves.toEqual(cards)
    expect(factory).toHaveBeenCalledWith('store-1')
    expect(unitCards).toHaveBeenCalledWith(units)
  })

  it('rechaza un contexto sin restaurante', async () => {
    await expect(query({ User: { id: 'u1' } })).rejects.toThrow('Restaurant is required in context')
    expect(factory).not.toHaveBeenCalled()
  })

  it('rechaza un contexto sin sesión', async () => {
    await expect(query({ restaurant: 'store-1' })).rejects.toThrow('Authentication is required')
    expect(factory).not.toHaveBeenCalled()
  })
})
