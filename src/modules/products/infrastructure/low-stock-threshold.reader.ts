import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'

import { DEFAULT_LOW_STOCK_THRESHOLD, parseLowStockThreshold } from '../domain/services/stock-status.service'

/** Componente de configuración de la tienda (ver configuration-schema.ts). */
export const STORE_SETTINGS_COMPONENT = 'StoreSettings'

const CACHE_TTL_MS = 30_000
const cache = new Map<string, { value: number, at: number }>()

/**
 * Umbral de stock bajo configurado por la tienda ("Umbral de stock bajo").
 * Cacheado 30 s por tienda: se lee por cada producto en listados y reportes.
 * Nunca falla: ante error o sin configurar devuelve el valor por defecto.
 */
export const loadLowStockThreshold = async (idStore: string, now: () => number = Date.now): Promise<number> => {
  if (!idStore) return DEFAULT_LOW_STOCK_THRESHOLD
  const cached = cache.get(idStore)

  if (cached && now() - cached.at < CACHE_TTL_MS) return cached.value
  let value = DEFAULT_LOW_STOCK_THRESHOLD

  try {
    const rows = await AppConfigurationServices.getAll.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: STORE_SETTINGS_COMPONENT,
      limit: 200,
      offset: 0
    }) as unknown as Array<{ key: string, value: unknown }>
    const row = (Array.isArray(rows) ? rows : []).find(item => item?.key === 'lowStockThreshold')

    value = parseLowStockThreshold(row?.value) ?? DEFAULT_LOW_STOCK_THRESHOLD
  } catch (error) {
    console.warn('[products] low stock threshold unavailable, using default:', error instanceof Error ? error.message : error)
  }
  cache.set(idStore, { value, at: now() })

  return value
}

/** Solo para tests / tras guardar la configuración. */
export const clearLowStockThresholdCache = (idStore?: string): void => {
  if (idStore) cache.delete(idStore)
  else cache.clear()
}
