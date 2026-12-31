import { DateTime } from 'luxon'

/**
 * Partition keys by business period. Pure: no SQL, no table names.
 *
 * A key is computed once, from the business instant of the record that owns the data (the sale,
 * the stock movement), converted to the commercial time zone. It is then stored with the record
 * and never recomputed when reading.
 *
 *   NONE      → 'ALL'       one partition for everything (the starting configuration)
 *   YEAR      → '2027'
 *   SEMESTER  → '2027H1'
 *   QUARTER   → '2027Q1'    Q1 = January–March … Q4 = October–December
 */
export type PartitionGranularity = 'NONE' | 'YEAR' | 'SEMESTER' | 'QUARTER'

export const ALL_PARTITION = 'ALL'
export const BUSINESS_ZONE = 'America/Bogota'

const KEY = /^(ALL|\d{4}(Q[1-4]|H[12])?)$/
const GRANULARITIES: readonly PartitionGranularity[] = ['NONE', 'YEAR', 'SEMESTER', 'QUARTER']

export class PartitionKeyError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'PartitionKeyError'
  }
}

export const isPartitionKey = (value: unknown): value is string => typeof value === 'string' && KEY.test(value)
export const isGranularity = (value: unknown): value is PartitionGranularity => GRANULARITIES.includes(value as PartitionGranularity)

const assertKey = (key: string): string => {
  if (!isPartitionKey(key)) throw new PartitionKeyError(`Clave de partición inválida: ${String(key)}`)

  return key
}
const local = (instant: Date, zone: string): DateTime => {
  const value = DateTime.fromJSDate(instant, { zone })

  if (!value.isValid) throw new PartitionKeyError('Instante o zona horaria inválidos para calcular la partición')

  return value
}

export function partitionKeyOf (instant: Date, granularity: PartitionGranularity, zone: string = BUSINESS_ZONE): string {
  if (granularity === 'NONE') return ALL_PARTITION
  const { year, month } = local(instant, zone)

  if (granularity === 'YEAR') return String(year)
  if (granularity === 'SEMESTER') return `${year}H${month <= 6 ? 1 : 2}`

  return `${year}Q${Math.ceil(month / 3)}`
}

/** Half-open range [start, end) in UTC that a key covers. 'ALL' has no bounds of its own. */
export function partitionRange (key: string, zone: string = BUSINESS_ZONE): { start: Date | null, end: Date | null } {
  assertKey(key)
  if (key === ALL_PARTITION) return { start: null, end: null }
  const year = Number(key.slice(0, 4))
  const period = key.slice(4)
  const [firstMonth, months] = period === '' ? [1, 12] : period[0] === 'H' ? [(Number(period[1]) - 1) * 6 + 1, 6] : [(Number(period[1]) - 1) * 3 + 1, 3]
  const start = DateTime.fromObject({ year, month: firstMonth, day: 1 }, { zone })

  return { start: start.toUTC().toJSDate(), end: start.plus({ months }).toUTC().toJSDate() }
}

/** The key of the period right after `key` (same granularity). */
export function nextPartitionKey (key: string, zone: string = BUSINESS_ZONE): string {
  const { end } = partitionRange(key, zone)

  if (!end) throw new PartitionKeyError('La partición única no tiene siguiente')
  const granularity: PartitionGranularity = key.length === 4 ? 'YEAR' : key[4] === 'H' ? 'SEMESTER' : 'QUARTER'

  return partitionKeyOf(end, granularity, zone)
}

/** Suffix used in physical table names: all, 2027, 2027_h1, 2027_q1. */
export const partitionSuffix = (key: string): string => {
  assertKey(key)

  return key === ALL_PARTITION ? 'all' : key.length === 4 ? key : `${key.slice(0, 4)}_${key.slice(4).toLowerCase()}`
}
