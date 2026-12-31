import { zonedWallToUtcMs, zoneOffsetMs } from '@shared/domain/zoned-calendar'

import { createSaleCostStore } from '../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import { isUnprofitable } from '../../domain/metrics/profitability-engine'
import type {
 ProductProfitabilityTrendPoint, UnprofitableProducts, ZonedMonthRange
} from '../../domain/types'
import { computeProfitability, type ProfitabilityDeps } from './profitability-reader'

const money = (minor: bigint | null): number | null => minor === null ? null : Number(minor) / 100

/** Los últimos `count` meses civiles en `timeZone`, el más antiguo primero; el último es el mes en curso (parcial). */
export function lastZonedMonths (now: Date, count: number, timeZone: string): ZonedMonthRange[] {
  const local = new Date(now.getTime() + zoneOffsetMs(now.getTime(), timeZone))
  const year = local.getUTCFullYear()
  const current = local.getUTCMonth()

  return Array.from({ length: count }, (_, index) => {
    const month = current - (count - 1 - index)

    return {
      month: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7),
      startAt: new Date(zonedWallToUtcMs(year, month, 1, timeZone)).toISOString(),
      endAt: new Date(zonedWallToUtcMs(year, month + 1, 1, timeZone)).toISOString()
    }
  })
}

/** Meses calculados a la vez: la conexión (SQLite en escritorio) es compartida con la caja. */
export const TREND_CONCURRENCY = 3

/** Estados concluidos, margen objetivo y puerto de costo se leen una vez para todos los meses (no cambian entre meses). */
export function sharedProfitabilityDeps (deps: ProfitabilityDeps): ProfitabilityDeps {
  let statusIds: Promise<string[]> | null = null
  let target: Promise<number | null> | null = null
  const { targetMarginPct } = deps

  return {
    ...deps,
    store: deps.store ?? createSaleCostStore(deps.storeId, null),
    concludedStatusIds: async () => await (statusIds ??= deps.concludedStatusIds()),
    ...(targetMarginPct ? { targetMarginPct: async () => await (target ??= targetMarginPct()) } : {})
  }
}

/**
 * Tendencia mensual de un producto con la misma computación del diagnóstico y de la tabla (`computeProfitability`
 * con `productId`). Un mes sin fila del motor (sin ventas ni devoluciones) o con datos incompletos queda en null:
 * nunca se rellena con ceros.
 */
export async function readProductProfitabilityTrend (deps: ProfitabilityDeps, productId: string, months: readonly ZonedMonthRange[]): Promise<ProductProfitabilityTrendPoint[]> {
  const shared = sharedProfitabilityDeps(deps)
  const points: ProductProfitabilityTrendPoint[] = []

  for (let index = 0; index < months.length; index += TREND_CONCURRENCY) {
    const batch = months.slice(index, index + TREND_CONCURRENCY)
    const computations = await Promise.all(batch.map(async month => await computeProfitability(shared, { startAt: month.startAt, endAt: month.endAt }, 'PRODUCT', productId)))

    batch.forEach((month, offset) => {
      const computation = computations[offset]
      const row = computation.rows.find(item => item.key === productId) ?? null

      points.push({
        ...month,
        units: row?.units ?? 0,
        revenueExTax: money(row?.revenueExTax ?? null),
        cost: money(row?.cost ?? null),
        profit: money(row?.profit ?? null),
        marginPct: row?.marginPct ?? null,
        verdict: row?.verdict ?? 'UNKNOWN',
        taxedPeriod: computation.salesTaxMinor !== 0n
      })
    })
  }

  return points
}

/** Productos no rentables del periodo según el veredicto del motor único, de mayor a menor pérdida (utilidad ascendente). */
export async function readUnprofitableProducts (deps: ProfitabilityDeps, range: { startAt: string, endAt: string }, limit: number): Promise<UnprofitableProducts> {
  const { rows, salesTaxMinor } = await computeProfitability(deps, range, 'PRODUCT')
  // Con ventas pero sin veredicto: se informan aparte para no presentar «ninguno» cuando no se pudo evaluar.
  const unknown = rows.filter(row => row.key !== '' && row.verdict === 'UNKNOWN' && row.saleUnits > 0).length
  const flagged = rows
    .filter(row => row.key !== '' && isUnprofitable(row.verdict))
    .sort((a, b) => {
      const pa = a.profit ?? 0n
      const pb = b.profit ?? 0n

      if (pa !== pb) return pa < pb ? -1 : 1

      return (a.marginPct ?? 0) - (b.marginPct ?? 0) || a.key.localeCompare(b.key)
    })
  const page = flagged.slice(0, limit)
  const names = await deps.namesOf('PRODUCT', page.map(row => row.key))

  return {
    total: flagged.length,
    unknown,
    taxedPeriod: salesTaxMinor !== 0n,
    items: page.map(row => ({ id: row.key, name: names.get(row.key) ?? null, verdict: row.verdict, marginPct: row.marginPct, profit: money(row.profit) }))
  }
}
