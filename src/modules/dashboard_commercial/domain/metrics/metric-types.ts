/**
 * Tipos del registro de métricas de la tendencia financiera. Todo importe es `bigint` en centavos; el
 * paso a Float para GraphQL ocurre una sola vez (metric-format.ts).
 */
export type MetricGroup = 'SALES' | 'PROFITABILITY' | 'COSTS' | 'LOSSES' | 'PURCHASES' | 'TAXES'
export type MetricUnit = 'MONEY' | 'COUNT' | 'PERCENT'
export type ChartKind = 'LINE' | 'BAR' | 'AREA'

/** Fuentes de datos (cada una detrás de un puerto): la consulta solo toca las que piden las métricas. */
export type MetricSourceId = 'sales' | 'cost' | 'purchases' | 'writeOffs' | 'delivery' | 'courier'

/** Ventas del intervalo: venta por fecha de creación, devolución por fecha de confirmación. */
export interface SalesAcc {
  gross: bigint
  refunds: bigint
  /** Σ (versión vigente − versión reemplazada) de las ventas corregidas; ya incluido en `gross`. */
  corrections: bigint
  corrected: number
  discounts: bigint
  /** Impuesto recaudado sobre mercancía menos el impuesto devuelto en el intervalo. */
  tax: bigint
  orders: number
  units: number
}

/** Costo congelado del intervalo: SALE en la fecha de la venta, RETURN en la de reconocimiento. `*Cost` solo cubre la parte con costo conocido. */
export interface CostAcc {
  saleQty: number
  saleUnknownQty: number
  saleCost: bigint
  returnQty: number
  returnUnknownQty: number
  returnCost: bigint
  /** Solo en el total del periodo: lo sin costo se vendió y se devolvió en la misma venta, así que el costo NETO sí se conoce. */
  netKnown?: boolean
  /** Diferencias del precio de compra de lo ya vendido (factura, nota crédito o devolución al proveedor). Puede ser negativo. */
  purchaseAdjustment: bigint
}

/** Compras del intervalo, por fecha contable. */
export interface PurchaseAcc {
  invoiceTotal: bigint
  invoiceTax: bigint
  creditTotal: bigint
  creditTax: bigint
  vatDeductible: bigint
  received: bigint
  paid: bigint
  paidApplied: bigint
}

/** Mensajero que asume el comercio, según lo indicado al vender. Informativo: no tiene asiento. */
export interface CourierAcc {
  cost: bigint
  /** Domicilios de un mensajero externo sin costo indicado. */
  missing: number
}
export const emptyCourier = (): CourierAcc => ({ cost: 0n, missing: 0 })

export interface Accumulators {
  sales?: SalesAcc
  cost?: CostAcc
  purchases?: PurchaseAcc
  /** Σ asiento 519530 (débito − crédito) por fecha contable. */
  writeOffs?: bigint
  /** Ingreso por domicilios del comercio, sin su impuesto, por fecha contable. */
  delivery?: bigint
  courier?: CourierAcc
}

/** Valor crudo: MONEY = centavos (bigint), COUNT = entero, PERCENT = porcentaje con 2 decimales. null = no determinable. */
export type RawValue = bigint | number | null

export interface MetricDefinition {
  id: string
  group: MetricGroup
  unit: MetricUnit
  label: string
  description: string
  /** Σ intervalos = total del periodo. */
  additive: boolean
  chart: ChartKind
  /** Un valor negativo es una mala noticia (se pinta como pérdida). */
  negativeIsBad: boolean
  requires: readonly MetricSourceId[]
  compute: (acc: Accumulators) => RawValue
}

/** Métrica conocida pero no calculable con los datos de hoy: se rechaza con el motivo. */
export interface UnavailableMetric {
  id: string
  reason: string
}

export const emptySales = (): SalesAcc => ({ gross: 0n, refunds: 0n, corrections: 0n, corrected: 0, discounts: 0n, tax: 0n, orders: 0, units: 0 })
export const emptyCost = (): CostAcc => ({ saleQty: 0, saleUnknownQty: 0, saleCost: 0n, returnQty: 0, returnUnknownQty: 0, returnCost: 0n, purchaseAdjustment: 0n })
export const emptyPurchases = (): PurchaseAcc => ({
  invoiceTotal: 0n, invoiceTax: 0n, creditTotal: 0n, creditTax: 0n, vatDeductible: 0n, received: 0n, paid: 0n, paidApplied: 0n
})

export const addSales = (a: SalesAcc, b: SalesAcc): SalesAcc => ({
  gross: a.gross + b.gross, refunds: a.refunds + b.refunds, corrections: a.corrections + b.corrections, corrected: a.corrected + b.corrected, discounts: a.discounts + b.discounts, tax: a.tax + b.tax,
  orders: a.orders + b.orders, units: a.units + b.units
})
export const addCost = (a: CostAcc, b: CostAcc): CostAcc => ({
  saleQty: a.saleQty + b.saleQty, saleUnknownQty: a.saleUnknownQty + b.saleUnknownQty, saleCost: a.saleCost + b.saleCost,
  returnQty: a.returnQty + b.returnQty, returnUnknownQty: a.returnUnknownQty + b.returnUnknownQty, returnCost: a.returnCost + b.returnCost,
  purchaseAdjustment: a.purchaseAdjustment + b.purchaseAdjustment
})
export const addPurchases = (a: PurchaseAcc, b: PurchaseAcc): PurchaseAcc => ({
  invoiceTotal: a.invoiceTotal + b.invoiceTotal, invoiceTax: a.invoiceTax + b.invoiceTax,
  creditTotal: a.creditTotal + b.creditTotal, creditTax: a.creditTax + b.creditTax, vatDeductible: a.vatDeductible + b.vatDeductible,
  received: a.received + b.received, paid: a.paid + b.paid, paidApplied: a.paidApplied + b.paidApplied
})
export const addAccumulators = (a: Accumulators, b: Accumulators): Accumulators => ({
  ...(a.sales || b.sales ? { sales: addSales(a.sales ?? emptySales(), b.sales ?? emptySales()) } : {}),
  ...(a.cost || b.cost ? { cost: addCost(a.cost ?? emptyCost(), b.cost ?? emptyCost()) } : {}),
  ...(a.purchases || b.purchases ? { purchases: addPurchases(a.purchases ?? emptyPurchases(), b.purchases ?? emptyPurchases()) } : {}),
  ...(a.writeOffs !== undefined || b.writeOffs !== undefined ? { writeOffs: (a.writeOffs ?? 0n) + (b.writeOffs ?? 0n) } : {}),
  ...(a.delivery !== undefined || b.delivery !== undefined ? { delivery: (a.delivery ?? 0n) + (b.delivery ?? 0n) } : {}),
  ...(a.courier !== undefined || b.courier !== undefined ? { courier: { cost: (a.courier?.cost ?? 0n) + (b.courier?.cost ?? 0n), missing: (a.courier?.missing ?? 0) + (b.courier?.missing ?? 0) } } : {})
})
