import { type SaleCostStore,SLOT_MS } from '../../../inventory_valuation/application/sale-cost-store'
import { loadUnitCosts } from '../../../inventory_valuation/application/unit-costs'
import { createSaleCostStore } from '../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import type {
 BucketAssigner, CostMetricSource, MetricRange
} from '../../domain/metrics/metric-sources'
import { type CostAcc,emptyCost } from '../../domain/metrics/metric-types'
import { uncostedUnitsBySlot } from '../../domain/metrics/uncosted-units'
import { loadPurchaseCostAdjustments } from './purchase-cost-adjustment-source'

/**
 * Fuente de costo: totales por franja del resumen de costo (Parte A). SALE en la franja de la venta,
 * RETURN en la de reconocimiento de la devolución; `costMinor` es solo la parte con costo conocido y
 * `unknownQty` va aparte (nunca se convierte en 0). Año por franja ≈ 74 ms a 1 M de ventas.
 * `adjustments`: diferencias del precio de compra de lo ya vendido (van en el costo del estado de resultados).
 * `soldUnits`: unidades vendidas por franja del mismo rango; las que no dejaron línea de costo cuentan como desconocidas.
 */
export function createCostMetricSource (
  storeId: string, soldUnits: (range: MetricRange) => Iterable<{ slot: number, units: number }>, store?: SaleCostStore,
  adjustments: (buckets: BucketAssigner) => Promise<Map<string, bigint>> = async buckets => await loadPurchaseCostAdjustments(storeId, buckets)
): CostMetricSource {
  const costs = (): SaleCostStore => store ?? createSaleCostStore(storeId, null)
  const window = (range: MetricRange): { fromMs: number, toMs: number } => ({ fromMs: Date.parse(range.startAt), toMs: Date.parse(range.endAt) })

  return {
    async load (range: MetricRange, buckets: BucketAssigner): Promise<Map<string, CostAcc>> {
      const [rows, adjusted] = await Promise.all([costs().slotTotals(window(range)), adjustments(buckets)])
      const out = new Map<string, CostAcc>()
      const accOf = (slot: number): CostAcc | null => {
        const key = buckets.keyOfInstant(slot * SLOT_MS)

        if (key === null) return null
        const acc = out.get(key) ?? emptyCost()

        out.set(key, acc)

        return acc
      }

      for (const [slot, units] of uncostedUnitsBySlot(soldUnits(range), rows)) {
        const acc = accOf(slot)

        if (acc) { acc.saleQty += units; acc.saleUnknownQty += units }
      }
      for (const row of rows) {
        const acc = accOf(row.slot)

        if (!acc) continue
        if (row.kind === 'SALE') {
          acc.saleQty += row.qty
          acc.saleUnknownQty += row.unknownQty
          acc.saleCost += row.costMinor
        } else {
          acc.returnQty += row.qty
          acc.returnUnknownQty += row.unknownQty
          acc.returnCost += row.costMinor
        }
      }
      for (const [key, minor] of adjusted) {
        const acc = out.get(key) ?? emptyCost()

        acc.purchaseAdjustment += minor
        out.set(key, acc)
      }

      return out
    },
    async netUnknownUnits (range: MetricRange): Promise<number> {
      const [units, slots] = await Promise.all([loadUnitCosts(storeId, new Date(range.startAt), new Date(range.endAt), costs()), costs().slotTotals(window(range))])
      let pending = 0

      for (const total of units.values()) pending += total.unknownQty
      for (const missing of uncostedUnitsBySlot(soldUnits(range), slots).values()) pending += missing

      return pending
    }
  }
}
