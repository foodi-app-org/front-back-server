import type {
 BucketAssigner, MetricRange, SalesMetricSource
} from '../../domain/metrics/metric-sources'
import { emptySales, type SalesAcc } from '../../domain/metrics/metric-types'

/** Venta concluida (o franja de 15 min de ventas) tal como la lee el repositorio del dashboard. */
export interface SaleFact { createdAt: string | Date, count: number, originalMinor: bigint, discountMinor: bigint, taxMinor: bigint, units: number }
/** Devolución completada, fechada en su confirmación. */
export interface RefundFact { confirmedAt: string | Date, amountMinor: bigint, taxMinor: bigint }
/** Corrección de contenido: la versión reemplazada sale del bruto en la fecha de la corrección. */
export interface CorrectionFact { confirmedAt: string | Date, amountMinor: bigint, taxMinor: bigint, discountMinor: bigint, units: number, newMinor: bigint }

const instantOf = (value: string | Date): Date =>
  value instanceof Date ? value : new Date(String(value).trim().replace(' ', 'T').replace(' +00:00', 'Z').replace('+00:00', 'Z'))

/**
 * Fuente de ventas: no vuelve a leer la base; acumula los eventos que el repositorio ya cargó para la
 * serie base (ventas por creación, devoluciones por confirmación), con las mismas claves de intervalo.
 */
export function createSalesMetricSource (load: (range: MetricRange) => Promise<{ sales: readonly SaleFact[], refunds: readonly RefundFact[], corrections: readonly CorrectionFact[] }>): SalesMetricSource {
  return {
    async load (range: MetricRange, buckets: BucketAssigner): Promise<Map<string, SalesAcc>> {
      const { sales, refunds, corrections } = await load(range)
      const out = new Map<string, SalesAcc>()
      const acc = (instant: string | Date): SalesAcc | null => {
        const key = buckets.keyOfInstant(instantOf(instant))

        if (key === null) return null
        const existing = out.get(key)

        if (existing) return existing
        const created = emptySales()

        out.set(key, created)

        return created
      }

      for (const sale of sales) {
        const bucket = acc(sale.createdAt)

        if (!bucket) continue
        bucket.gross += sale.originalMinor
        bucket.discounts += sale.discountMinor
        bucket.tax += sale.taxMinor
        bucket.orders += sale.count
        bucket.units += Number.isFinite(sale.units) ? sale.units : 0
      }
      for (const refund of refunds) {
        const bucket = acc(refund.confirmedAt)

        if (!bucket) continue
        bucket.refunds += refund.amountMinor
        bucket.tax -= refund.taxMinor
      }

      for (const correction of corrections) {
        const bucket = acc(correction.confirmedAt)

        if (!bucket) continue
        bucket.gross -= correction.amountMinor
        bucket.discounts -= correction.discountMinor
        bucket.tax -= correction.taxMinor
        bucket.orders -= 1
        bucket.units -= correction.units
        bucket.corrections += correction.newMinor - correction.amountMinor
        bucket.corrected += 1
      }

      return out
    }
  }
}
