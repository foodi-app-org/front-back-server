import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'

import {
 STORE_SETUP_COMPONENT, STORE_SETUP_DISMISSED_KEY, STORE_SETUP_USES_RECIPES_KEY
} from '../domain/store-setup'

export interface StoreSetupFlags {
  dismissed: boolean
  /** null while the merchant has not answered. */
  usesRecipes: boolean | null
}

/** Store-scoped answers saved from /setup. Never throws: defaults when config is unavailable. */
export const readStoreSetupFlags = async (idStore: string): Promise<StoreSetupFlags> => {
  try {
    const rows = await AppConfigurationServices.getAll.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: STORE_SETUP_COMPONENT,
      limit: 10,
      offset: 0
    }) as unknown as Array<{ key: string, value: unknown }>
    const list = Array.isArray(rows) ? rows : []
    const recipes = list.find(row => row?.key === STORE_SETUP_USES_RECIPES_KEY)?.value

    return {
      dismissed: list.some(row => row?.key === STORE_SETUP_DISMISSED_KEY && row.value === true),
      usesRecipes: typeof recipes === 'boolean' ? recipes : null
    }
  } catch (error) {
    console.warn('[store_setup] setup flags unavailable, assuming defaults:', error instanceof Error ? error.message : error)

    return { dismissed: false, usesRecipes: null }
  }
}
