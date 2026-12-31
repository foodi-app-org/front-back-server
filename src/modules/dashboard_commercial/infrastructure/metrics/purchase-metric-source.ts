import { type PurchaseMetricsPort,SequelizePurchaseMetrics } from '../../../purchases/application/purchase-metrics'
import type {
 BucketAssigner, MetricRange, PurchaseMetricSource
} from '../../domain/metrics/metric-sources'
import { emptyPurchases, type PurchaseAcc } from '../../domain/metrics/metric-types'

/** Fuente de compras: acumulados por fecha contable del puerto de compras, asignados al intervalo de la serie. */
export function createPurchaseMetricSource (storeId: string, port: PurchaseMetricsPort = new SequelizePurchaseMetrics(storeId)): PurchaseMetricSource {
  return {
    async load (_range: MetricRange, buckets: BucketAssigner): Promise<Map<string, PurchaseAcc>> {
      const days = await port.daily(buckets.accountingDates.from, buckets.accountingDates.to)
      const out = new Map<string, PurchaseAcc>()

      for (const day of days) {
        const key = buckets.keyOfAccountingDate(day.date)

        if (key === null) continue
        const acc = out.get(key) ?? emptyPurchases()

        out.set(key, acc)
        acc.invoiceTotal += day.invoiceTotal
        acc.invoiceTax += day.invoiceTax
        acc.creditTotal += day.creditTotal
        acc.creditTax += day.creditTax
        acc.vatDeductible += day.vatDeductible
        acc.received += day.received
        acc.paid += day.paid
        acc.paidApplied += day.paidApplied
      }

      return out
    }
  }
}
