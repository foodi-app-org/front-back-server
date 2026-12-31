import type { SaleFacts } from '../../sales/domain/sale-settlement'
import { computeSalesIndicators } from '../../sales/domain/sales-indicators'
import type {
 MetricDefinition, MetricReading, RewardCondition
} from './rule-engine'

/** Cohort metrics at an exclusive cutoff. Not a measure of collected money. */
export const SALES_METRICS: ReadonlyMap<string, MetricDefinition> = new Map([
  ['sales.effective.count', { unit: 'count' }],
  ['sales.net.amount', { unit: 'COP_minor' }]
])

export type SalesMetricSnapshot = {
  startAt: string
  endAt: string
  readings: ReadonlyMap<string, MetricReading>
}

/** Caller must provide a tenant-scoped, complete cohort for [startAt, endAt). */
export function salesMetricSnapshot(cohort: readonly SaleFacts[], startAt: string, endAt: string, cutoff = endAt): SalesMetricSnapshot {
  const start = Date.parse(startAt), end = Date.parse(endAt)

  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error('REWARDS_INVALID_PERIOD')
  // Bogotá's current UTC−05:00 civil month boundaries; never accept a partial month.
  const local = new Date(start - 5 * 60 * 60 * 1000)
  const monthStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1, 5)
  const nextMonth = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1, 5)

  if (start !== monthStart || end !== nextMonth) throw new Error('REWARDS_INVALID_MONTH')
  if (!Number.isFinite(Date.parse(cutoff)) || Date.parse(cutoff) < end) throw new Error('REWARDS_INVALID_CUTOFF')
  for (const sale of cohort) {
    const created = Date.parse(sale.createdAt)

    if (!Number.isFinite(created) || created < start || created >= end) throw new Error('REWARDS_SALE_OUTSIDE_PERIOD')
  }
  const indicators = computeSalesIndicators({ cohort, periodRefunds: [], movements: [], cutoff })

  // Do not award anything based on incomplete or contradictory financial facts.
  if (indicators.issues.length > 0 || indicators.effectiveNetAmountMinor < 0n) throw new Error('REWARDS_UNRELIABLE_SALES_FACTS')

  return {
    startAt, endAt,
    readings: new Map([
      ['sales.effective.count', { unit: 'count', value: String(indicators.effectiveSalesCount) }],
      ['sales.net.amount', { unit: 'COP_minor', value: indicators.effectiveNetAmountMinor.toString() }]
    ])
  }
}

/** The snapshot is scoped by the application before being passed to the evaluator. */
export function readSalesMetric(snapshot: SalesMetricSnapshot, condition: RewardCondition): MetricReading | null {
  return snapshot.readings.get(condition.metric) ?? null
}
