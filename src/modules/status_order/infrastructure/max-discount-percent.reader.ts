import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'

import { parseMaxDiscountPercent } from '../application/sale-pricing-policy'

/**
 * D-12: StoreSettings.maxDiscountPercent (descuento que aplica quien solo tiene orders.create).
 * Sin caché: se lee una vez por venta que lo necesita. Ausente o inválido → DEFAULT_MAX_DISCOUNT_PERCENT.
 */
export const loadMaxDiscountPercent = async (idStore: string): Promise<number> => {
  const rows = await AppConfigurationServices.getAll.execute({
    scope: ConfigurationScope.STORE, ownerId: idStore, componentName: 'StoreSettings', limit: 200, offset: 0
  }) as unknown as Array<{ key: string, value: unknown }>

  return parseMaxDiscountPercent((Array.isArray(rows) ? rows : []).find(item => item?.key === 'maxDiscountPercent')?.value)
}
