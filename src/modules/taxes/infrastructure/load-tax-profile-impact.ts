import { Op } from 'sequelize'
import { StateProduct } from '@modules/products/domain/entities/products.entity'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 profileAfterChange, simulateTaxProfileImpact, TaxProfileChange, TaxProfileImpact
} from '../domain/tax-profile-impact'
import { loadCategoryTaxes } from './load-category-taxes'
import { loadTaxProfile, readSettings } from './load-tax-profile'

/** R10.03: simula el cambio de perfil sobre los productos no archivados de la tienda. Solo lectura. */
export async function loadTaxProfileImpact (storeId: string, change: TaxProfileChange, at: Date = new Date()): Promise<TaxProfileImpact> {
  const [settings, before, categories, products] = await Promise.all([
    readSettings(storeId),
    loadTaxProfile(storeId, undefined, at),
    loadCategoryTaxes(storeId),
    models.Product.schema(getTenantName(storeId)).findAll({
      where: { idStore: storeId, pState: { [Op.ne]: StateProduct.ARCHIVED } },
      attributes: ['pId', 'taxCode', 'priceIncludesTax', 'vat', 'carProId'],
      raw: true
    }) as unknown as Promise<Array<{ taxCode?: string | null, priceIncludesTax?: boolean | null, vat?: number | string | null, carProId?: string | null }>>
  ])

  return simulateTaxProfileImpact({ products, categories, before, after: profileAfterChange(settings, change, before), at })
}
