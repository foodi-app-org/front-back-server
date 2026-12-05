/** @jest-environment node */
const productSold = { create: jest.fn() }
const shoppingCart = { create: jest.fn() }
const product = { findOne: jest.fn() }
jest.mock('../../../../shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    Product: { schema: () => product },
    ProductSold: { schema: () => productSold },
    ShoppingCart: { schema: () => shoppingCart }
  }
}))
import { SequelizeShoppingCartRepository } from './sequelize.controller.repository'
import type { ShoppingCart } from '../../domain/entities/shopping.entity'

/** R3: el snapshot vendido lleva el idStore de la venta, nunca el del catálogo (salvo la mutación pública legada). */
describe('SequelizeShoppingCartRepository.create: idStore del producto vendido', () => {
  const catalog = { pId: 'cat-1', pName: 'P', pCode: 'C', ProPrice: 10, idStore: 'OTRO-COMERCIO' }
  beforeEach(() => {
    jest.clearAllMocks()
    product.findOne.mockResolvedValue({ ...catalog, get: () => ({ ...catalog }) })
    productSold.create.mockImplementation(async (row: Record<string, unknown>) => ({ pId: row.pId }))
    shoppingCart.create.mockImplementation(async (row: Record<string, unknown>) => ({ get: () => row }))
  })
  const cart = (over: Partial<ShoppingCart> = {}) => ({ pId: 'cat-1', pCodeRef: 'REF-1', cantProducts: 1, ...over }) as ShoppingCart

  it('en un tenant usa el idStore de la venta aunque el catálogo tenga otro', async () => {
    await new SequelizeShoppingCartRepository('tenant_store-1').create(cart({ idStore: 'store-1' }))
    expect(productSold.create.mock.calls[0][0]).toMatchObject({ idStore: 'store-1', optionalProductId: 'cat-1' })
  })

  it('en un tenant sin idStore de la venta falla y no escribe nada (no hereda el del catálogo)', async () => {
    await expect(new SequelizeShoppingCartRepository('tenant_store-1').create(cart())).rejects.toThrow(/idStore de la venta/)
    expect(productSold.create).not.toHaveBeenCalled()
    expect(shoppingCart.create).not.toHaveBeenCalled()
  })
})
