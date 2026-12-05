import { salesMetricSnapshot, readSalesMetric, SALES_METRICS } from './sales-metrics'
import { evaluateRewardRule } from './rule-engine'
import type { SaleFacts, RefundFact } from '../../sales/domain/sale-settlement'

const start = '2026-12-01T05:00:00.000Z', end = '2027-01-01T05:00:00.000Z'
const sale = (saleId: string, refunds: RefundFact[] = [], orderState = 4): SaleFacts => ({ saleId, saleReference: saleId, orderState, createdAt: '2026-12-02T05:00:00.000Z', originalMinor: 10000n, soldUnits: 1, refunds })
const refund = (status: RefundFact['status'], amountMinor: bigint, confirmedAt: string | null): RefundFact => ({ status, amountMinor, units: 1, confirmedAt, requestedAt: '2026-12-05T05:00:00.000Z' })

describe('reward sales metrics', () => {
  it('counts only effective sales and subtracts confirmed partial refunds at the exclusive cutoff', () => {
    const snapshot = salesMetricSnapshot([
      sale('paid'), sale('partial', [refund('COMPLETED', 3000n, '2026-12-06T05:00:00.000Z')]),
      sale('full', [refund('COMPLETED', 10000n, '2026-12-06T05:00:00.000Z')]),
      sale('pending', [refund('PENDING_EXTERNAL', 10000n, null)]), sale('unpaid', [], 1)
    ], start, end)
    expect(snapshot.readings.get('sales.effective.count')?.value).toBe('3')
    expect(snapshot.readings.get('sales.net.amount')?.value).toBe('27000')
    expect(evaluateRewardRule({ metric: 'sales.net.amount', op: 'gte', value: '27000', unit: 'COP_minor', window: { kind: 'calendar_month', timeZone: 'America/Bogota' } }, SALES_METRICS, c => readSalesMetric(snapshot, c)).matched).toBe(true)
  })
  it('does not silently use duplicate or contradictory sale facts', () => {
    expect(() => salesMetricSnapshot([sale('x'), sale('x')], start, end)).toThrow('REWARDS_UNRELIABLE_SALES_FACTS')
    expect(() => salesMetricSnapshot([sale('x', [refund('COMPLETED', 11000n, '2026-12-06T05:00:00.000Z')])], start, end)).toThrow('REWARDS_UNRELIABLE_SALES_FACTS')
  })
  it('rejects a partial month or a cutoff in the wrong timezone', () => {
    expect(() => salesMetricSnapshot([], start, '2026-12-31T05:00:00.000Z')).toThrow('REWARDS_INVALID_MONTH')
    expect(() => salesMetricSnapshot([], '2026-12-01T00:00:00.000Z', end)).toThrow('REWARDS_INVALID_MONTH')
  })
  it('rejects sales outside the requested cohort', () => {
    expect(() => salesMetricSnapshot([{ ...sale('x'), createdAt: end }], start, end)).toThrow('REWARDS_SALE_OUTSIDE_PERIOD')
  })
})
