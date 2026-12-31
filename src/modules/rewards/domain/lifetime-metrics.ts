import { type SaleFacts,settleSale } from '../../sales/domain/sale-settlement'
import { computeSalesIndicators } from '../../sales/domain/sales-indicators'
import type {
 MetricDefinition, MetricReading, RewardCondition
} from './rule-engine'

/**
 * Controlled registry of lifetime metrics. A program can only reference these keys;
 * a metric outside this list keeps its achievement in DRAFT.
 */
export const LIFETIME_METRICS: ReadonlyMap<string, MetricDefinition> = new Map([
  ['sales.effective.count', { unit: 'count' }],
  ['sales.net.amount', { unit: 'COP_minor' }],
  ['sales.active_days.count', { unit: 'count' }],
  ['sales.active_days.streak', { unit: 'count' }],
  ['products.active.count', { unit: 'count' }],
  ['products.barcode.count', { unit: 'count' }],
  ['cash.sessions.balanced.count', { unit: 'count' }],
  ['employees.active.count', { unit: 'count' }],
  ['store.age.days', { unit: 'count' }],
  ['whatsapp.ready.count', { unit: 'count' }]
])

/** Spanish labels for the operator rule builder; keys must match LIFETIME_METRICS. */
export const LIFETIME_METRIC_LABELS: Readonly<Record<string, string>> = {
  'sales.effective.count': 'Ventas efectivas',
  'sales.net.amount': 'Ventas netas (COP)',
  'sales.active_days.count': 'Días con ventas',
  'sales.active_days.streak': 'Racha máxima de días con ventas',
  'products.active.count': 'Productos activos',
  'products.barcode.count': 'Productos con código de barras válido',
  'cash.sessions.balanced.count': 'Cierres de caja sin diferencia',
  'employees.active.count': 'Empleados activos',
  'store.age.days': 'Antigüedad del comercio (días)',
  'whatsapp.ready.count': 'Sesiones de WhatsApp conectadas'
}

export type LifetimeReadings = ReadonlyMap<string, MetricReading>
const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const bogotaDay = (iso: string): number => Math.floor((Date.parse(iso) - BOGOTA_OFFSET_MS) / DAY_MS)

/**
 * Sales metrics over the whole life of the store at `cutoff`, derived only from settleSale and
 * computeSalesIndicators: a pending, cancelled or fully refunded sale is never effective.
 */
/**
 * A $0 sale is a real sale (100% discount, courtesy, promotion): it counts as one effective sale and
 * adds $0 to monetary goals. Rewards only ignores records without merchandise AND without value
 * (no units sold, no amount): they carry no commercial fact. Reports keep their own definition.
 */
export const isRewardableSale = (sale: SaleFacts): boolean => sale.soldUnits > 0 || sale.originalMinor > 0n

export function lifetimeSalesReadings(all: readonly SaleFacts[], cutoff: string): Map<string, MetricReading> {
  const cohort = all.filter(isRewardableSale)
  const indicators = computeSalesIndicators({ cohort, periodRefunds: [], movements: [], cutoff })

  if (indicators.issues.length > 0 || indicators.effectiveNetAmountMinor < 0n) throw new Error('REWARDS_UNRELIABLE_SALES_FACTS')
  const days = new Set<number>()

  for (const sale of cohort) {
    const { state } = settleSale(sale, cutoff)

    if (state === 'PAID' || state === 'PARTIALLY_REFUNDED') days.add(bogotaDay(sale.createdAt))
  }
  const ordered = [...days].sort((a, b) => a - b)
  let best = 0
  let run = 0

  for (let i = 0; i < ordered.length; i++) {
    run = i > 0 && ordered[i] === ordered[i - 1] + 1 ? run + 1 : 1
    best = Math.max(best, run)
  }

  return new Map([
    ['sales.effective.count', { unit: 'count', value: String(indicators.effectiveSalesCount) }],
    ['sales.net.amount', { unit: 'COP_minor', value: indicators.effectiveNetAmountMinor.toString() }],
    ['sales.active_days.count', { unit: 'count', value: String(days.size) }],
    ['sales.active_days.streak', { unit: 'count', value: String(best) }]
  ])
}

/** Current streak: consecutive Bogotá days with effective sales ending today or yesterday. */
export function currentStreak(cohort: readonly SaleFacts[], cutoff: string): number {
  const days = new Set<number>()

  for (const sale of cohort) {
    const { state } = settleSale(sale, cutoff)

    if (state === 'PAID' || state === 'PARTIALLY_REFUNDED') days.add(bogotaDay(sale.createdAt))
  }
  const today = bogotaDay(cutoff)
  let day = days.has(today) ? today : today - 1
  let streak = 0

  while (days.has(day)) { streak++; day-- }

  return streak
}

/** GS1 check digit for EAN-8, UPC-A (12), EAN-13 and GTIN-14. */
export function isValidBarcode(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const code = value.trim()

  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false
  const digits = code.split('').map(Number)
  const check = digits.pop() as number
  const sum = digits.reverse().reduce((acc, digit, i) => acc + digit * (i % 2 === 0 ? 3 : 1), 0)

  return (10 - (sum % 10)) % 10 === check
}

export const countReading = (value: number): MetricReading => ({ unit: 'count', value: String(Math.max(0, Math.floor(value))) })

export function readLifetimeMetric(readings: LifetimeReadings, condition: RewardCondition): MetricReading | null {
  return readings.get(condition.metric) ?? null
}
