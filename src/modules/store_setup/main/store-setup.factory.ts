import { DismissStoreSetupUseCase } from '../application/dismiss-store-setup.usecase'
import { GetStoreSetupStatusUseCase } from '../application/get-store-setup-status.usecase'
import { SetUsesRecipesUseCase } from '../application/set-uses-recipes.usecase'
import { AppConfigurationStoreSetupWriter } from '../infrastructure/app-configuration-store-setup.writer'
import { SequelizeStoreSetupReader } from '../infrastructure/sequelize-store-setup.reader'

const writer = new AppConfigurationStoreSetupWriter()

export const StoreSetupServices = {
  status: new GetStoreSetupStatusUseCase(new SequelizeStoreSetupReader()),
  dismiss: new DismissStoreSetupUseCase(writer),
  setUsesRecipes: new SetUsesRecipesUseCase(writer)
}
