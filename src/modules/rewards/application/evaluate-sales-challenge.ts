import type { SaleFacts } from '../../sales/domain/sale-settlement'
import {
 evaluateRewardRule, type RuleResult,validateRewardRule
} from '../domain/rule-engine'
import {
 readSalesMetric,SALES_METRICS, salesMetricSnapshot
} from '../domain/sales-metrics'

export interface RewardsSalesFactsPort {
  /** Must return all sales in [startAt, endAt) for the authenticated tenant only. */
  cohort(range: { startAt: string; endAt: string }): Promise<SaleFacts[]>
}

/** Read-only simulation; this does not grant XP, coins, or any entitlement. */
export class EvaluateSalesChallenge {
  constructor(private readonly facts: RewardsSalesFactsPort) {}

  async execute(input: { rule: unknown; startAt: string; endAt: string; now?: Date }): Promise<RuleResult> {
    validateRewardRule(input.rule, SALES_METRICS)
    const now = input.now ?? new Date()

    if (!Number.isFinite(now.getTime()) || !Number.isFinite(Date.parse(input.endAt)) || Date.parse(input.endAt) > now.getTime()) throw new Error('REWARDS_PERIOD_NOT_CLOSED')
    // Validate bounds before querying and recheck actual facts afterwards.
    salesMetricSnapshot([], input.startAt, input.endAt)
    const cohort = await this.facts.cohort({ startAt: input.startAt, endAt: input.endAt })
    const snapshot = salesMetricSnapshot(cohort, input.startAt, input.endAt)

    return evaluateRewardRule(input.rule, SALES_METRICS, condition => readSalesMetric(snapshot, condition))
  }
}
