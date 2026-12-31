import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { ConfigurationEventSource } from '@modules/app_configurations/domain/entities/configuration-event.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'
import { fiscalModuleEnabled } from '@modules/electronic_invoicing/infrastructure/repositories/record-intent'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import {
  BUYER_DOCUMENT_COMPONENT, BUYER_DOCUMENT_KEY, type BuyerDocumentDeclaration, type BuyerDocumentRecord, type BuyerDocumentStore,
  obligationSigns, parseBuyerDocument
} from '../domain/buyer-document'

/** The configuration row keeps the last author and date; app_configuration_events keeps every change. */
export class AppConfigurationBuyerDocumentStore implements BuyerDocumentStore {
  async read(idStore: string): Promise<BuyerDocumentRecord> {
    const [row, profile, legal, electronicInvoicing] = await Promise.all([
      AppConfigurationServices.get.execute({
        scope: ConfigurationScope.STORE, ownerId: idStore, componentName: BUYER_DOCUMENT_COMPONENT, key: BUYER_DOCUMENT_KEY
      }),
      loadTaxProfile(idStore),
      models.StoreLegalProfile.schema('public').findOne({ where: { idStore }, attributes: ['personType'], raw: true }) as Promise<{ personType?: string | null } | null>,
      fiscalModuleEnabled(idStore)
    ])
    const declaration = parseBuyerDocument(row?.value)

    return {
      declaration,
      declaredAt: declaration && row?.updatedAt ? new Date(row.updatedAt) : null,
      declaredBy: declaration ? row?.updatedBy ?? row?.createdBy ?? null : null,
      signs: obligationSigns(profile, legal?.personType ?? null),
      electronicInvoicing
    }
  }

  async save(idStore: string, actorId: string, declaration: BuyerDocumentDeclaration): Promise<void> {
    await AppConfigurationServices.upsert.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: BUYER_DOCUMENT_COMPONENT,
      key: BUYER_DOCUMENT_KEY,
      value: declaration,
      actorId,
      source: ConfigurationEventSource.USER
    })
  }
}
