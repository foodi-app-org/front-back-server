import type { FiscalDocumentType, FiscalEnvironment } from './fiscal-document'
import type { FiscalRange } from './ports'
import { NumberingError } from './ports'

/**
 * Identidad de una numeración ante la DIAN. No es el id del rango: cerrarlo y volver a crearlo, o restaurar una base
 * anterior a su creación, produce otro id para los mismos números.
 */
export const fenceKey = (range: Pick<FiscalRange, 'environment' | 'docType' | 'prefix'>): string => `${range.environment}-${range.docType}-${range.prefix}`

/** Primer consecutivo de un rango nuevo: después de lo que marcan el equipo y los rangos cerrados de la misma numeración. */
export const startingNumber = (from: bigint, last: bigint | null, consumed: readonly bigint[]): bigint =>
  [last ?? 0n, ...consumed].reduce((next, used) => used >= next ? used + 1n : next, from)

/** Rango vigente con consecutivos, en el orden recibido (vigencia y número): agota una resolución antes de pasar a la siguiente. */
export const openRange = (ranges: readonly FiscalRange[], docType: FiscalDocumentType, environment: FiscalEnvironment, today: string): FiscalRange | null =>
  ranges.find(range => range.docType === docType && range.environment === environment && range.active && range.validFrom <= today && range.validTo >= today && range.nextNumber <= range.toNumber) ?? null

/** Comprueba un rango antes de tomar su siguiente consecutivo. `last` es la marca de agua externa a la base. */
export function assertRangeUsable (range: FiscalRange, today: string, last: bigint | null): void {
  if (!range.active) throw new NumberingError('RANGE_INACTIVE', 'El rango de numeración está inactivo')
  if (range.validFrom > today || range.validTo < today) throw new NumberingError('RANGE_EXPIRED', 'La resolución de numeración no está vigente')
  if (range.nextNumber < range.fromNumber || range.nextNumber > range.toNumber) throw new NumberingError('RANGE_EXHAUSTED', 'Se agotó el rango de numeración autorizado')
  // La marca nace con el rango: si falta, la base se movió de equipo o se restauró junto con su carpeta.
  if (last === null) throw new NumberingError('NUMBERING_UNFENCED', 'Falta el control de consecutivos de este equipo: concilia el último número con la DIAN antes de continuar')
  if (range.nextNumber <= last) {
    throw new NumberingError('NUMBERING_BEHIND', `El siguiente consecutivo (${range.nextNumber}) ya se usó: la base parece restaurada de un respaldo. Concilia con la DIAN antes de continuar`)
  }
}

/** Alertas previas al agotamiento o vencimiento, para tramitar otra resolución a tiempo. */
export function rangeAlerts (range: FiscalRange, today: string): string[] {
  const left = range.toNumber - range.nextNumber + 1n
  const total = range.toNumber - range.fromNumber + 1n
  const days = Math.round((Date.parse(range.validTo) - Date.parse(today)) / 86_400_000)

  return [...(left <= 0n ? ['EXHAUSTED'] : left * 10n <= total ? ['LOW'] : []), ...(days < 0 ? ['EXPIRED'] : days <= 30 ? ['EXPIRING'] : [])]
}
