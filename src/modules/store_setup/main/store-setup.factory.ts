import { DeclareBuyerDocumentUseCase } from '../application/declare-buyer-document.usecase'
import { DismissStoreSetupUseCase } from '../application/dismiss-store-setup.usecase'
import { GetStoreSetupStatusUseCase } from '../application/get-store-setup-status.usecase'
import { SetUsesRecipesUseCase } from '../application/set-uses-recipes.usecase'
import { AppConfigurationBuyerDocumentStore } from '../infrastructure/app-configuration-buyer-document.store'
import { AppConfigurationStoreSetupWriter } from '../infrastructure/app-configuration-store-setup.writer'
import { SequelizeStoreSetupReader } from '../infrastructure/sequelize-store-setup.reader'

const writer = new AppConfigurationStoreSetupWriter()
const buyerDocument = new AppConfigurationBuyerDocumentStore()

export const StoreSetupServices = {
  status: new GetStoreSetupStatusUseCase(new SequelizeStoreSetupReader()),
  dismiss: new DismissStoreSetupUseCase(writer),
  setUsesRecipes: new SetUsesRecipesUseCase(writer),
  buyerDocument: (idStore: string) => buyerDocument.read(idStore),
  declareBuyerDocument: new DeclareBuyerDocumentUseCase(buyerDocument)
}
