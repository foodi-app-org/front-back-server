import type { MetricUnit, RawValue } from './metric-types'

/**
 * Único punto donde el valor crudo pasa a Float para GraphQL: dinero (centavos) / 100, conteos y
 * porcentajes tal cual. null se conserva (no determinable ≠ 0).
 */
export const toGraphqlFloat = (unit: MetricUnit, raw: RawValue): number | null => {
  if (raw === null) return null

  return unit === 'MONEY' ? Number(raw) / 100 : Number(raw)
}
