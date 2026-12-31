import { evaluateRewardRule, validateRewardRule } from './rule-engine'

const registry = new Map([['sales.effective.count', { unit: 'count' as const }], ['sales.net.amount', { unit: 'COP_minor' as const }]])
const condition = (metric: string, unit: 'count' | 'COP_minor', value: string) => ({ metric, unit, value, op: 'gte', window: { kind: 'calendar_month', timeZone: 'America/Bogota' } })

describe('reward rules', () => {
  it('compares exact integer units without losing precision', () => {
    const rule = { all: [condition('sales.effective.count', 'count', '100'), condition('sales.net.amount', 'COP_minor', '200000000')] }

    expect(evaluateRewardRule(rule, registry, c => ({ unit: c.unit, value: c.unit === 'count' ? '100' : '200000000' })).matched).toBe(true)
    expect(evaluateRewardRule(rule, registry, c => ({ unit: c.unit, value: c.unit === 'count' ? '100' : '199999999' })).matched).toBe(false)
  })
  it('propagates missing readings without treating them as zero', () => {
    const a = condition('sales.effective.count', 'count', '1')

    expect(evaluateRewardRule({ all: [a] }, registry, () => null).matched).toBeNull()
    expect(evaluateRewardRule({ any: [a, a] }, registry, () => null).matched).toBeNull()
  })
  it('preserves AND and OR semantics with unknown inputs', () => {
    const a = condition('sales.effective.count', 'count', '1')
    const b = condition('sales.net.amount', 'COP_minor', '1')
    const read = (c: { unit: 'count' | 'COP_minor' }) => c.unit === 'count' ? { unit: c.unit, value: '0' } : null

    expect(evaluateRewardRule({ all: [a, b] }, registry, read).matched).toBe(false)
    expect(evaluateRewardRule({ any: [a, b] }, registry, read).matched).toBeNull()
  })
  it('rejects unknown metrics, mismatched units, executable fields and malformed amounts', () => {
    for (const bad of [{ ...condition('unknown', 'count', '1') }, { ...condition('sales.effective.count', 'COP_minor', '1') }, { ...condition('sales.effective.count', 'count', '1'), expression: 'x' }, condition('sales.effective.count', 'count', '1.5')]) {
      expect(() => validateRewardRule(bad, registry)).toThrow()
    }
  })
  it('rejects oversized or cyclic input and incorrect metric readings', () => {
    const cycle: { all: unknown[] } = { all: [] }

 cycle.all.push(cycle)
    expect(() => validateRewardRule(cycle, registry)).toThrow('RULE_LIMIT_EXCEEDED')
    expect(() => evaluateRewardRule(condition('sales.effective.count', 'count', '1'), registry, () => ({ unit: 'COP_minor', value: '1' }))).toThrow('METRIC_INVALID_READING')
  })
})
