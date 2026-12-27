import { DateTime } from 'luxon'

import { zonedWallToUtcMs } from '../../../../shared/domain/zoned-calendar'
import { getBucketKey, type TrendGranularity } from '../../../../shared/utils/period-range.utils'
import { toGraphqlFloat } from './metric-format'
import { percentOf } from './metric-registry'
import type {
 BucketAssigner, MetricRange, MetricSources
} from './metric-sources'
import {
  type Accumulators, addAccumulators, type CostAcc, emptyCost, emptyCourier, emptyPurchases, emptySales,
type MetricDefinition, type MetricSourceId, type RawValue
} from './metric-types'

/** Intervalo de la serie ya calculada por `bucketTrend` (misma clave, mismo estado). */
export interface SeriesBucket { bucket: string, status: 'closed' | 'open' | 'future' }

export interface MetricPeriod {
  range: MetricRange
  buckets: readonly SeriesBucket[]
}

export interface MetricValueOut { id: string, value: number | null }
export interface MetricTotalOut { id: string, value: number | null, previous: number | null, changeAbs: number | null, changePct: number | null }
export interface MetricCoverageOut { unitsPct: number | null, amountPct: number | null, soldUnits: number, unknownCostUnits: number }

export interface MetricsResult {
  points: MetricValueOut[][]
  previousPoints: MetricValueOut[][]
  totals: MetricTotalOut[]
  coverage: MetricCoverageOut | null
  notes: string[]
}

/**
 * Asignador de intervalos con la MISMA resolución y zona horaria que `bucketTrend` (getBucketKey).
 * Una fecha contable (sin hora) se fecha a las 00:00 locales: con granularidad horaria cae en la
 * primera hora del día (la fecha contable no tiene hora).
 */
export function createBucketAssigner (range: MetricRange, granularity: TrendGranularity, timezone: string, keys: ReadonlySet<string>, orderedKeys: readonly string[] = [...keys]): BucketAssigner {
  const pick = (key: string | null): string | null => key !== null && keys.has(key) ? key : null
  const first = DateTime.fromISO(range.startAt, { zone: 'utc' }).setZone(timezone).toFormat('yyyy-MM-dd')
  const last = DateTime.fromISO(range.endAt, { zone: 'utc' }).minus({ milliseconds: 1 }).setZone(timezone).toFormat('yyyy-MM-dd')
  // Inicio (ms UTC) de cada intervalo, una sola vez: asignar una franja es una búsqueda binaria, no un cálculo de calendario
  // por fila (37.000 franjas por año tardaban ~400 ms con Luxon). La clave sigue siendo la de getBucketKey.
  const starts = orderedKeys.map(key => ({ key, at: DateTime.fromISO(key, { zone: timezone }).toMillis() })).filter(entry => Number.isFinite(entry.at)).sort((a, b) => a.at - b.at)
  const exact = starts.length === orderedKeys.length
  const keyOfMs = (ms: number): string | null => {
    if (!exact) return pick(getBucketKey(new Date(ms), granularity, timezone))
    let low = 0
    let high = starts.length - 1

    if (!(high >= 0) || ms < starts[0].at) return null
    while (low < high) {
      const mid = (low + high + 1) >> 1

      if (starts[mid].at <= ms) low = mid; else high = mid - 1
    }

    return starts[low].key
  }

  return {
    keyOfInstant: instant => keyOfMs(instant instanceof Date ? instant.getTime() : instant),
    keyOfAccountingDate: date => {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)

      if (!match) return null

      return pick(getBucketKey(new Date(zonedWallToUtcMs(Number(match[1]), Number(match[2]) - 1, Number(match[3]), timezone)), granularity, timezone))
    },
    accountingDates: { from: first, to: last < first ? first : last }
  }
}

const SOURCE_IDS: readonly MetricSourceId[] = ['sales', 'cost', 'purchases', 'writeOffs', 'delivery', 'courier']

/** Fuentes que piden las métricas seleccionadas: solo esas se consultan. */
export const requiredSources = (definitions: readonly MetricDefinition[]): Set<MetricSourceId> =>
  new Set(definitions.flatMap(definition => [...definition.requires]))

/**
 * El costo NETO del periodo se conoce si cada venta sin costo se devolvió, ella misma, sin costo: no queda nada por
 * costear. Solo cambia el neto: el costo bruto, la cobertura y los intervalos siguen avisando las unidades sin costo.
 */
async function settleUnknown (total: Accumulators, sources: MetricSources, range: MetricRange): Promise<Accumulators> {
  const cost = total.cost

  if (!cost || cost.saleUnknownQty <= 0 || cost.returnUnknownQty <= 0 || !sources.cost?.netUnknownUnits) return total

  return await sources.cost.netUnknownUnits(range) > 0 ? total : { ...total, cost: { ...cost, netKnown: true } }
}

type PeriodData = { range: MetricRange, keys: string[], statuses: Map<string, SeriesBucket['status']>, perBucket: Map<string, Accumulators>, total: Accumulators }

async function loadPeriod (
  period: MetricPeriod, needed: ReadonlySet<MetricSourceId>, sources: MetricSources, granularity: TrendGranularity, timezone: string
): Promise<PeriodData> {
  const keys = period.buckets.map(bucket => bucket.bucket)
  const assigner = createBucketAssigner(period.range, granularity, timezone, new Set(keys), keys)
  const [sales, cost, purchases, writeOffs, delivery, courier] = await Promise.all([
    needed.has('sales') ? sources.sales?.load(period.range, assigner) : undefined,
    needed.has('cost') ? sources.cost?.load(period.range, assigner) : undefined,
    needed.has('purchases') ? sources.purchases?.load(period.range, assigner) : undefined,
    needed.has('writeOffs') ? sources.writeOffs?.load(period.range, assigner) : undefined,
    needed.has('delivery') ? sources.delivery?.load(period.range, assigner) : undefined,
    needed.has('courier') ? sources.courier?.load(period.range, assigner) : undefined
  ])
  const perBucket = new Map<string, Accumulators>()
  let total: Accumulators = {
    ...(sales ? { sales: emptySales() } : {}), ...(cost ? { cost: emptyCost() } : {}),
    ...(purchases ? { purchases: emptyPurchases() } : {}), ...(writeOffs ? { writeOffs: 0n } : {}), ...(delivery ? { delivery: 0n } : {}), ...(courier ? { courier: emptyCourier() } : {})
  }

  for (const key of keys) {
    const acc: Accumulators = {
      ...(sales ? { sales: sales.get(key) ?? emptySales() } : {}), ...(cost ? { cost: cost.get(key) ?? emptyCost() } : {}),
      ...(purchases ? { purchases: purchases.get(key) ?? emptyPurchases() } : {}), ...(writeOffs ? { writeOffs: writeOffs.get(key) ?? 0n } : {}),
      ...(delivery ? { delivery: delivery.get(key) ?? 0n } : {}), ...(courier ? { courier: courier.get(key) ?? emptyCourier() } : {})
    }

    perBucket.set(key, acc)
    total = addAccumulators(total, acc)
  }

  total = await settleUnknown(total, sources, period.range)

  return { range: period.range, keys, statuses: new Map(period.buckets.map(bucket => [bucket.bucket, bucket.status])), perBucket, total }
}

const asBigint = (value: RawValue): bigint | null => value === null ? null : typeof value === 'bigint' ? value : BigInt(Math.round(value))

/** Variación entre periodos desde valores crudos; los porcentajes (PERCENT) varían en puntos y no llevan %. */
function change (definition: MetricDefinition, current: RawValue, previous: RawValue): { changeAbs: number | null, changePct: number | null } {
  if (current === null || previous === null) return { changeAbs: null, changePct: null }
  if (definition.unit === 'PERCENT') return { changeAbs: Math.round((Number(current) - Number(previous)) * 100) / 100, changePct: null }
  const cur = asBigint(current)!
  const prev = asBigint(previous)!
  const diff = cur - prev

  return {
    changeAbs: toGraphqlFloat(definition.unit, diff),
    changePct: prev === 0n ? null : percentOf(diff, prev < 0n ? -prev : prev)
  }
}

const coverageOf = (cost: CostAcc | undefined): MetricCoverageOut | null => {
  if (!cost) return null
  const sold = Math.round(cost.saleQty)
  const unknown = Math.round(cost.saleUnknownQty)

  return {
    unitsPct: cost.saleQty <= 0 ? null : Math.round(((cost.saleQty - cost.saleUnknownQty) / cost.saleQty) * 10000) / 100,
    // El ingreso por línea no se guarda junto al costo: la cobertura por importe no es exacta aquí (ver notas).
    amountPct: null,
    soldUnits: sold,
    unknownCostUnits: unknown
  }
}

function notesOf (
  definitions: readonly MetricDefinition[], needed: ReadonlySet<MetricSourceId>, total: Accumulators, granularity: TrendGranularity
): string[] {
  const notes: string[] = []
  const ids = new Set(definitions.map(definition => definition.id))
  const cost = total.cost

  if (cost && cost.saleUnknownQty > 0) {
    const pct = cost.saleQty > 0 ? Math.round(((cost.saleQty - cost.saleUnknownQty) / cost.saleQty) * 10000) / 100 : 0

    notes.push(`Costo incompleto: ${Math.round(cost.saleUnknownQty)} de ${Math.round(cost.saleQty)} unidades vendidas no tienen costo conocido (cobertura ${pct} %). El costo de ventas, la utilidad, el margen y el markup no se calculan para los intervalos afectados; no se completan con ceros.`)
  } else if (cost && cost.returnUnknownQty > 0) {
    notes.push('Hay devoluciones de unidades sin costo conocido: el costo neto, la utilidad y el margen no se calculan para los intervalos afectados.')
  }
  if (cost && cost.saleUnknownQty > 0) {
    notes.push('La cobertura por importe y la utilidad de lo que sí tiene costo no se ofrecen en la tendencia: el ingreso por línea no se guarda junto al costo y prorratearlo sería una estimación. Consulta la rentabilidad por producto o categoría.')
  }
  if ([...ids].some(id => ['gross_profit', 'gross_margin', 'markup', 'avg_profit_per_sale'].includes(id))) {
    notes.push('Utilidad bruta = ingreso sin impuestos + domicilios del comercio − costo de ventas neto, como en el estado de resultados. No descuenta gastos operativos, nómina, arriendo ni compras: no es utilidad neta.')
  }
  if (needed.has('writeOffs')) {
    notes.push('Las mermas son los ajustes de inventario a la baja (asiento 519530). Vencimientos, deterioros y robo no se separan porque el motivo del ajuste es texto libre.')
  }
  if (needed.has('purchases')) {
    notes.push('Las compras se fechan por fecha contable (sin hora)' + (granularity === 'hour' ? ': en la vista por hora se muestran en la primera hora del día' : '') + '. Una compra no es un gasto del periodo ni se resta de las ventas.')
  }
  if (needed.has('sales') && !needed.has('cost') && [...ids].some(id => id === 'revenue_ex_tax')) {
    notes.push('Ingreso sin impuestos = ventas netas − impuestos recaudados (tarifa vigente el día de cada venta).')
  }

  return notes
}

/**
 * Calcula las métricas pedidas sobre la serie. Solo consulta las fuentes que esas métricas requieren;
 * cada intervalo se calcula desde acumulados (jamás se suman ni promedian porcentajes). Los intervalos
 * futuros no tienen cifra (null). El periodo anterior se calcula igual, alineado por índice.
 */
export async function computeMetrics (input: {
  definitions: readonly MetricDefinition[]
  sources: MetricSources
  current: MetricPeriod
  previous: MetricPeriod
  granularity: TrendGranularity
  timezone: string
}): Promise<MetricsResult> {
  const { definitions, sources, granularity, timezone } = input
  const needed = requiredSources(definitions)

  for (const id of needed) if (!SOURCE_IDS.includes(id) || !sources[id]) throw new Error(`Fuente de métricas no configurada: ${id}`)
  const [current, previous] = await Promise.all([
    loadPeriod(input.current, needed, sources, granularity, timezone),
    loadPeriod(input.previous, needed, sources, granularity, timezone)
  ])
  const series = (data: PeriodData): MetricValueOut[][] => data.keys.map(key => {
    const future = data.statuses.get(key) === 'future'
    const acc = data.perBucket.get(key) ?? {}

    return definitions.map(definition => ({ id: definition.id, value: future ? null : toGraphqlFloat(definition.unit, definition.compute(acc)) }))
  })
  const totals = definitions.map((definition): MetricTotalOut => {
    const value = definition.compute(current.total)
    const before = definition.compute(previous.total)

    return { id: definition.id, value: toGraphqlFloat(definition.unit, value), previous: toGraphqlFloat(definition.unit, before), ...change(definition, value, before) }
  })

  return {
    points: series(current),
    previousPoints: series(previous),
    totals,
    coverage: coverageOf(current.total.cost),
    notes: notesOf(definitions, needed, current.total, granularity)
  }
}
