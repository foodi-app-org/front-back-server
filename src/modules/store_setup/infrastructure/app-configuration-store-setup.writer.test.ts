const upsert = jest.fn()

jest.mock('@modules/app_configurations/main/factories/app-configuration-services.factory', () => ({
  AppConfigurationServices: { upsert: { execute: (...args: unknown[]) => upsert(...args) } }
}))

import { AppConfigurationStoreSetupWriter } from './app-configuration-store-setup.writer'

it('writes StoreSetup.dismissed=true in the store scope', async () => {
  await new AppConfigurationStoreSetupWriter().dismiss('store-1', 'user-1')
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
    scope: 'STORE', ownerId: 'store-1', componentName: 'StoreSetup', key: 'dismissed', value: true, actorId: 'user-1'
  }))
})

it('writes StoreSetup.usesRecipes with the given answer', async () => {
  upsert.mockClear()
  await new AppConfigurationStoreSetupWriter().setUsesRecipes('store-1', 'user-1', false)
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
    scope: 'STORE', ownerId: 'store-1', componentName: 'StoreSetup', key: 'usesRecipes', value: false, actorId: 'user-1'
  }))
})
