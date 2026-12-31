import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { ConfigurationEventSource } from '@modules/app_configurations/domain/entities/configuration-event.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'

import {
 STORE_SETUP_COMPONENT, STORE_SETUP_DISMISSED_KEY, STORE_SETUP_USES_RECIPES_KEY, StoreSetupWriter
} from '../domain/store-setup'

export class AppConfigurationStoreSetupWriter implements StoreSetupWriter {
  async dismiss(idStore: string, actorId: string): Promise<void> {
    await this.save(idStore, actorId, STORE_SETUP_DISMISSED_KEY, true)
  }

  async setUsesRecipes(idStore: string, actorId: string, value: boolean): Promise<void> {
    await this.save(idStore, actorId, STORE_SETUP_USES_RECIPES_KEY, value)
  }

  private async save(idStore: string, actorId: string, key: string, value: boolean): Promise<void> {
    await AppConfigurationServices.upsert.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: STORE_SETUP_COMPONENT,
      key,
      value,
      actorId,
      source: ConfigurationEventSource.USER
    })
  }
}
