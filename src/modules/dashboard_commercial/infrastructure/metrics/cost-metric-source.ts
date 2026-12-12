import { createSaleCostStore } from '../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import { SLOT_MS, type SaleCostStore } from '../../../inventory_valuation/application/sale-cost-store'
import type { BucketAssigner, CostMetricSource, MetricRange } from '../../domain/metrics/metric-sources'
import { emptyCost, type CostAcc } from '../../domain/metrics/metric-types'

/**
 * Fuente de costo: totales por franja del resumen de costo (Parte A). SALE en la franja de la venta,
 * RETURN en la de reconocimiento de la devolución; `costMinor` es solo la parte con costo conocido y
 * `unknownQty` va aparte (nunca se convierte en 0). Año por franja ≈ 74 ms a 1 M de ventas.
 */
export function createCostMetricSource (storeId: string, store?: SaleCostStore): CostMetricSource {
  return {
    async load (range: MetricRange, buckets: BucketAssigner): Promise<Map<string, CostAcc>> {
      const rows = await (store ?? createSaleCostStore(storeId, null)).slotTotals({ fromMs: Date.parse(range.startAt), toMs: Date.parse(range.endAt) })
      const out = new Map<string, CostAcc>()
      for (const row of rows) {
        const key = buckets.keyOfInstant(row.slot * SLOT_MS)
        if (key === null) continue
        const acc = out.get(key) ?? emptyCost()
        out.set(key, acc)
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

      return out
    }
  }
}
