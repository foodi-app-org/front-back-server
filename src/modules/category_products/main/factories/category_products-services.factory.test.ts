/** @jest-environment node */
const storeActivityCount = jest.fn()
const activityCount = jest.fn()

jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    StoreEconomicActivity: { schema: () => ({ count: storeActivityCount }) },
    EconomicActivity: { schema: () => ({ count: activityCount }) }
  }
}))

import { isActiveStoreActivity } from './category_products-services.factory'

describe('C3: isActiveStoreActivity', () => {
  beforeEach(() => { storeActivityCount.mockReset(); activityCount.mockReset() })

  it('exige actividad vinculada a la tienda y activa en el catálogo (eaState ACTIVE)', async () => {
    storeActivityCount.mockResolvedValue(1)
    activityCount.mockResolvedValue(1)
    await expect(isActiveStoreActivity('store-1', 'ea-1')).resolves.toBe(true)
    expect(storeActivityCount).toHaveBeenCalledWith({ where: { idStore: 'store-1', eaId: 'ea-1' } })
    expect(activityCount).toHaveBeenCalledWith({ where: { eaId: 'ea-1', eaState: 1 } })
  })

  it('actividad inactiva en el catálogo → false aunque esté vinculada', async () => {
    storeActivityCount.mockResolvedValue(1)
    activityCount.mockResolvedValue(0)
    await expect(isActiveStoreActivity('store-1', 'ea-1')).resolves.toBe(false)
  })

  it('actividad no vinculada a la tienda → false', async () => {
    storeActivityCount.mockResolvedValue(0)
    activityCount.mockResolvedValue(1)
    await expect(isActiveStoreActivity('store-1', 'ea-1')).resolves.toBe(false)
  })
})
