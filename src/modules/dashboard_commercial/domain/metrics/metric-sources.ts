import type {
 CostAcc, CourierAcc, PurchaseAcc, SalesAcc
} from './metric-types'

/**
 * Puertos de las fuentes de métricas. Cada uno entrega ACUMULADOS en centavos por intervalo del
 * periodo (clave de intervalo = la de `bucketTrend`); nunca porcentajes.
 */
export interface MetricRange { startAt: string, endAt: string }

/** Asigna un instante o una fecha contable local (YYYY-MM-DD) al intervalo de la serie; null = fuera de la serie. */
export interface BucketAssigner {
  keyOfInstant: (instant: Date | number) => string | null
  keyOfAccountingDate: (date: string) => string | null
  /** Fechas contables locales (YYYY-MM-DD) de la primera a la última que toca el rango, inclusivas. */
  accountingDates: { from: string, to: string }
}

export interface SalesMetricSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, SalesAcc>>
}
export interface CostMetricSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, CostAcc>>
  /** Unidades sin costo del rango que no se compensan: una venta sin costo y su propia devolución sin costo se anulan (0 = el costo del periodo sí se conoce). */
  netUnknownUnits?: (range: MetricRange) => Promise<number>
}
export interface PurchaseMetricSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, PurchaseAcc>>
}
export interface WriteOffMetricSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, bigint>>
}
export interface DeliveryIncomeSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, bigint>>
}
export interface CourierCostSource {
  load: (range: MetricRange, buckets: BucketAssigner) => Promise<Map<string, CourierAcc>>
}

export interface MetricSources {
  sales?: SalesMetricSource
  cost?: CostMetricSource
  purchases?: PurchaseMetricSource
  writeOffs?: WriteOffMetricSource
  delivery?: DeliveryIncomeSource
  courier?: CourierCostSource
}
