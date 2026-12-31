/** Declarative, bounded rules. Values are non-negative integer units, never JS/SQL. */
export type RewardUnit = 'count' | 'COP_minor'
export type RewardOperator = 'gte' | 'gt' | 'eq' | 'lte' | 'lt'
export type RewardWindow = { kind: 'calendar_month'; timeZone: 'America/Bogota' } | { kind: 'lifetime' }
export type RewardWindowKind = RewardWindow['kind']
const MONTHLY_ONLY: readonly RewardWindowKind[] = ['calendar_month']

export type RewardCondition = {
  metric: string
  op: RewardOperator
  value: string
  unit: RewardUnit
  window: RewardWindow
}
export type RewardRule = { all: RewardRule[] } | { any: RewardRule[] } | RewardCondition
export type MetricDefinition = { unit: RewardUnit }
export type MetricReading = { value: string; unit: RewardUnit }
export type RuleResult = { matched: boolean | null; explanation: RuleExplanation }
export type RuleExplanation =
  | { kind: 'all' | 'any'; matched: boolean | null; children: RuleExplanation[] }
  | { kind: 'condition'; metric: string; matched: boolean | null; actual: string | null; expected: string; unit: RewardUnit }

const MAX_DEPTH = 8
const MAX_NODES = 100
const MAX_INTEGER_DIGITS = 30
const operators = new Set<RewardOperator>(['gte', 'gt', 'eq', 'lte', 'lt'])
const integer = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && value.length <= MAX_INTEGER_DIGITS
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key))

/** Validate untrusted JSON against the registered metrics before publication or evaluation. */
export function validateRewardRule(input: unknown, registry: ReadonlyMap<string, MetricDefinition>, windows: readonly RewardWindowKind[] = MONTHLY_ONLY): asserts input is RewardRule {
  let nodes = 0
  const visit = (node: unknown, depth: number): void => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error('RULE_LIMIT_EXCEEDED')
    if (!record(node)) throw new Error('RULE_INVALID_NODE')
    if (Object.prototype.hasOwnProperty.call(node, 'all') || Object.prototype.hasOwnProperty.call(node, 'any')) {
      const key = Object.prototype.hasOwnProperty.call(node, 'all') ? 'all' : 'any'

      if (!exactKeys(node, [key]) || !Array.isArray(node[key]) || node[key].length === 0) throw new Error('RULE_INVALID_GROUP')
      for (const child of node[key]) visit(child, depth + 1)

      return
    }
    if (!exactKeys(node, ['metric', 'op', 'value', 'unit', 'window']) || typeof node.metric !== 'string' || !operators.has(node.op as RewardOperator) || !integer(node.value)) throw new Error('RULE_INVALID_CONDITION')
    const definition = registry.get(node.metric)

    if (!definition || (definition.unit !== 'count' && definition.unit !== 'COP_minor') || node.unit !== definition.unit) throw new Error('RULE_UNKNOWN_METRIC_OR_UNIT')
    const window = node.window
    const monthly = record(window) && exactKeys(window, ['kind', 'timeZone']) && window.kind === 'calendar_month' && window.timeZone === 'America/Bogota'
    const lifetime = record(window) && exactKeys(window, ['kind']) && window.kind === 'lifetime'

    if (!(monthly && windows.includes('calendar_month')) && !(lifetime && windows.includes('lifetime'))) throw new Error('RULE_INVALID_WINDOW')
  }

  visit(input, 1)
}

/** `read` must supply the snapshot for the requested window; missing data is unknown, not zero. */
export function evaluateRewardRule(input: unknown, registry: ReadonlyMap<string, MetricDefinition>, read: (condition: RewardCondition) => MetricReading | null, windows: readonly RewardWindowKind[] = MONTHLY_ONLY): RuleResult {
  validateRewardRule(input, registry, windows)
  const evaluate = (rule: RewardRule): RuleExplanation => {
    if ('all' in rule || 'any' in rule) {
      const kind = 'all' in rule ? 'all' : 'any'
      const children = (kind === 'all' ? (rule as { all: RewardRule[] }).all : (rule as { any: RewardRule[] }).any).map(evaluate)
      const states = children.map(child => child.matched)
      const matched = kind === 'all' ? (states.includes(false) ? false : states.includes(null) ? null : true) : (states.includes(true) ? true : states.includes(null) ? null : false)

      return { kind, matched, children }
    }
    const reading = read(rule)

    if (reading && (!integer(reading.value) || reading.unit !== rule.unit)) throw new Error('METRIC_INVALID_READING')
    let matched: boolean | null = null

    if (reading) {
      const actual = BigInt(reading.value), expected = BigInt(rule.value)

      matched = rule.op === 'gte' ? actual >= expected : rule.op === 'gt' ? actual > expected : rule.op === 'eq' ? actual === expected : rule.op === 'lte' ? actual <= expected : actual < expected
    }

    return { kind: 'condition', metric: rule.metric, matched, actual: reading?.value ?? null, expected: rule.value, unit: rule.unit }
  }
  const explanation = evaluate(input)

  return { matched: explanation.matched, explanation }
}
