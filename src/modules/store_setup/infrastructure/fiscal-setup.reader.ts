import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { readHasSales } from '@modules/taxes/infrastructure/sales-history'

import { isBuyerDocumentSettled } from '../domain/buyer-document'
import { AppConfigurationBuyerDocumentStore } from './app-configuration-buyer-document.store'

export interface FiscalSetup {
  taxDefined: boolean
  buyerDocumentDeclared: boolean
  /** A store that already sells is never sent back to /setup by the tax step. */
  hasSales: boolean
}

export const readFiscalSetup = async (idStore: string): Promise<FiscalSetup> => {
  const [profile, buyerDocument, hasSales] = await Promise.all([
    loadTaxProfile(idStore),
    new AppConfigurationBuyerDocumentStore().read(idStore),
    readHasSales(idStore)
  ])

  return { taxDefined: typeof profile.taxEnabledDeclared === 'boolean', buyerDocumentDeclared: isBuyerDocumentSettled(buyerDocument), hasSales }
}
