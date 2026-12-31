import { DateTime } from 'luxon'

import { ConfigurationScope } from '../domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '../main/factories/app-configuration-services.factory'

/**
 * D8: zona horaria regional del comercio (StoreSettings.timezone, "Zona horaria: Bogotá (GMT-5)").
 * Vacía o inválida → America/Bogota.
 */
export const DEFAULT_STORE_TIMEZONE = 'America/Bogota'

type ReadStoreSettings = (idStore: string) => Promise<Array<{ key: string, value: unknown }>>

const readStoreSettings: ReadStoreSettings = async idStore => {
  const rows = await AppConfigurationServices.getAll.execute({
    scope: ConfigurationScope.STORE,
    ownerId: idStore,
    componentName: 'StoreSettings',
    limit: 200,
    offset: 0
  }) as unknown as Array<{ key: string, value: unknown }>

  return Array.isArray(rows) ? rows : []
}

/** IANA válida o null. */
export const parseTimezone = (value: unknown): string | null => {
  const zone = typeof value === 'string' ? value.trim() : ''

  return zone && DateTime.local().setZone(zone).isValid ? zone : null
}

/** Zona configurada por el comercio, o null si no hay una válida (o no se pudo leer). */
export const loadStoreTimezoneSetting = async (idStore: string, read: ReadStoreSettings = readStoreSettings): Promise<string | null> => {
  if (!idStore) return null
  try {
    return parseTimezone((await read(idStore)).find(row => row?.key === 'timezone')?.value)
  } catch (error) {
    console.warn('[app_configurations] timezone unavailable, using default:', error instanceof Error ? error.message : error)

    return null
  }
}

/** Zona efectiva del comercio: la configurada o America/Bogota. */
export const loadStoreTimezone = async (idStore: string, read?: ReadStoreSettings): Promise<string> =>
  (await loadStoreTimezoneSetting(idStore, read)) ?? DEFAULT_STORE_TIMEZONE
