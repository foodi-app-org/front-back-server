import type { SaleFacts } from '../../sales/domain/sale-settlement'
import { EvaluateSalesChallenge } from './evaluate-sales-challenge'

const startAt = '2026-12-01T05:00:00.000Z', endAt = '2027-01-01T05:00:00.000Z'
const rule = { metric: 'sales.effective.count', op: 'gte', value: '1', unit: 'count', window: { kind: 'calendar_month', timeZone: 'America/Bogota' } }
const sale: SaleFacts = { saleId: 'a', saleReference: 'a', orderState: 4, createdAt: '2026-12-15T05:00:00.000Z', originalMinor: 100n, soldUnits: 1, refunds: [] }

describe('EvaluateSalesChallenge', () => {
  it('evaluates a closed month using the supplied tenant-scoped port', async () => {
    const cohort = jest.fn().mockResolvedValue([sale])
    const result = await new EvaluateSalesChallenge({ cohort }).execute({ rule, startAt, endAt, now: new Date(endAt) })

    expect(result.matched).toBe(true)
    expect(cohort).toHaveBeenCalledWith({ startAt, endAt })
  })
  it('rejects future or invalid periods and unregistered rules before any query', async () => {
    const cohort = jest.fn().mockResolvedValue([])
    const useCase = new EvaluateSalesChallenge({ cohort })

    await expect(useCase.execute({ rule, startAt, endAt, now: new Date(startAt) })).rejects.toThrow('REWARDS_PERIOD_NOT_CLOSED')
    await expect(useCase.execute({ rule, startAt, endAt: '2026-12-30T05:00:00.000Z', now: new Date(endAt) })).rejects.toThrow('REWARDS_INVALID_MONTH')
    await expect(useCase.execute({ rule: { ...rule, metric: 'unregistered' }, startAt, endAt, now: new Date(endAt) })).rejects.toThrow('RULE_UNKNOWN_METRIC_OR_UNIT')
    expect(cohort).not.toHaveBeenCalled()
  })
})
