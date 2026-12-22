import { DEFAULT_STORE_TIMEZONE, loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { DateTime } from 'luxon'

const ZONE_TTL_MS = 5 * 60_000
const zones = new Map<string, { zone: string, at: number }>()

/** Fecha de hoy (AAAA-MM-DD) en la zona del comercio. La zona se recuerda unos minutos: se consulta en cada venta con vencimientos. */
export const storeToday = async (storeId: string): Promise<string> => {
  const cached = zones.get(storeId)
  const zone = cached && Date.now() - cached.at < ZONE_TTL_MS ? cached.zone : await loadStoreTimezoneSetting(storeId) ?? DEFAULT_STORE_TIMEZONE

  if (zone !== cached?.zone || Date.now() - cached.at >= ZONE_TTL_MS) zones.set(storeId, { zone, at: Date.now() })

  return DateTime.now().setZone(zone).toISODate() ?? new Date().toISOString().slice(0, 10)
}
