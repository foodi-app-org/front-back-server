import type {
 ProductProfitAssessment, ProfitReason, ProfitRecommendation, ProfitVerdict
} from './metrics/profitability-engine'
/**
 * Domain types for the commercial + inventory dashboard aggregations.
 *
 * All monetary values are returned as numbers matching the stored
 * `orders_statuses.totalProductsPrice` (DECIMAL). The system is single-currency;
 * there is no per-order currency column in the data model.
 */

/**
 * Normalized, validated filter set shared by every dashboard aggregation.
 * Dates are already resolved to a half-open UTC interval `[startAt, endAt)`.
 */
export interface DashboardFilter {
  /** Inclusive lower bound (ISO UTC). */
  startAt: string
  /** Exclusive upper bound (ISO UTC). */
  endAt: string
  /** IANA business timezone used for bucketing/labels. */
  timezone: string
  /** Optional category ids (`product_models.carProId`) to scope by. */
  categoryIds?: string[]
  /** Optional product ids (`product_models.pId`) to scope by. */
  productIds?: string[]
  /** Free-text search (order code / product name) for listings. */
  search?: string
  /** 1-based page number for paginated listings. */
  page?: number
  /** Page size for paginated listings. */
  pageSize?: number
  /** Allowlisted sort field for listings. */
  sortBy?: string
  /** Sort direction. */
  sortDirection?: 'ASC' | 'DESC'
  /** Explicit trend granularity; absent = resolved from the range length. */
  granularity?: 'hour' | 'day' | 'week' | 'month'
  /**
   * Recent orders: persisted `order_status_types.state` values to list. Absent = concluded only
   * (behaviour before the filter existed).
   */
  statusStates?: number[]
  /** Recent orders: opaque keyset cursor (`nextCursor` of the previous page). Wins over `page`. */
  after?: string
}

/**
 * A single value plus its comparison against the previous equivalent period.
 */
export interface KpiMetric {
  /** Current-period value. */
  value: number
  /** Previous-period value, or null when no comparable history exists. */
  previousValue: number | null
  /**
   * Percentage change vs. previous period, or null when it cannot be computed
   * (e.g. previous is zero, or no historical data). Never Infinity/NaN.
   */
  percentageChange: number | null
  /** Qualitative direction derived from the comparison. */
  trend: 'up' | 'down' | 'flat' | 'unknown'
}

/**
 * One point of a time-series sparkline/trend.
 *
 * Two date perspectives live in a point and are never mixed inside a figure:
 * sale-date figures (`grossRevenue`, `discounts`, `tips`, `delivery`, `orders`,
 * `unitsSold`) belong to the bucket in which the sale was created; refund
 * figures (`refunds`, `refundCount`) to the bucket in which the refund was
 * CONFIRMED. `revenue` and `taxes` are the period flow: sale-date amount minus
 * what was refunded in the bucket, so both may be negative.
 */
export interface TrendPoint {
  /** Local bucket key (ISO-ish) in the business timezone. */
  bucket: string
  /** NET sales: `grossRevenue − refunds`. Negative when refunds exceed sales. */
  revenue: number
  /** Concluded sales created in the bucket (refunded or not). */
  orders: number
  /** Concluded sales after discount, before refunds. */
  grossRevenue: number
  /** Completed refunds confirmed in the bucket (positive magnitude). */
  refunds: number
  /** Number of completed refunds confirmed in the bucket. */
  refundCount: number
  /** Money discounted on the concluded sales of the bucket. */
  discounts: number
  /** Tax collected on merchandise (included + added) minus tax refunded in the bucket. */
  taxes: number
  /** Tips collected for the staff (liability, never income). */
  tips: number
  /** Delivery charged to customers (not part of merchandise revenue). */
  delivery: number
  /** Units sold on the concluded sales of the bucket. */
  unitsSold: number
  /** `grossRevenue / orders` of the bucket (0 without sales). */
  averageTicket: number
  /** Effect of the content corrections applied in the bucket (value in force − replaced), already inside `grossRevenue`. */
  corrections: number
  /** Content corrections applied in the bucket. */
  correctionCount: number
  /** `closed`, `open` (contains now) or `future` (no confirmed figure yet). */
  status: 'closed' | 'open' | 'future'
  /** Solo con métricas pedidas: valores en el orden pedido (null = no determinable). */
  metrics?: MetricValue[]
}

/** Valor de una métrica en un intervalo; null = no determinable con los datos disponibles (≠ 0). */
export interface MetricValue { id: string, value: number | null }

export interface MetricTotal { id: string, value: number | null, previous: number | null, changeAbs: number | null, changePct: number | null }

export interface MetricCoverage { unitsPct: number | null, amountPct: number | null, soldUnits: number, unknownCostUnits: number }

/**
 * KPI summary returned for the four top cards.
 */
export interface DashboardSummary {
  /** NET revenue: concluded sales minus refunds confirmed in the period. */
  revenue: KpiMetric
  /** ACC-1: NET revenue minus the tax collected in the period (taxes are not income). */
  revenueExcludingTax: KpiMetric
  /** Concluded sales before refunds. */
  grossRevenue: KpiMetric
  /** Completed refunds of concluded sales, by confirmation date. */
  refunds: KpiMetric
  /** Effective sales: concluded sales of the period not fully refunded (same as effectiveOrders.value). */
  orders: KpiMetric
  /** Concluded sales created in the period, including those refunded later. */
  grossOrders: KpiMetric
  /** Sales of the period fully refunded at the cut-off. */
  fullyRefundedOrders: KpiMetric
  /** Net of effective sales of the period divided by their count (COP). */
  averageTicket: KpiMetric
  /** D-02: neto de las ventas del periodo actualizado a hoy (sin comparación). */
  currentNetAverageTicket: KpiMetric
  /** Total catalog products (active). Not a stock/units figure. */
  products: KpiMetric
  /**
   * Active customers. LIMITATION: the schema has no order<->client relation,
   * so this counts active clients (`clients.clState = 1`), not "clients with
   * purchases in the period".
   */
  activeCustomers: KpiMetric
  /** Short revenue sparkline for the revenue card. */
  revenueSparkline: number[]
  /** Short orders sparkline for the orders card. */
  ordersSparkline: number[]
  /** The period the summary was computed for. */
  range: { startAt: string; endAt: string; timezone: string }
}

/**
 * Trend series with granularity metadata.
 */
export interface SalesTrend {
  granularity: 'hour' | 'day' | 'week' | 'month'
  points: TrendPoint[]
  /**
   * Same series for the immediately preceding period of equal duration, as it
   * closed, aligned by index with `points`.
   */
  previousPoints: TrendPoint[]
  /** Period of `points`. */
  range: { startAt: string; endAt: string; timezone: string }
  /** Period of `previousPoints`. */
  previousRange: { startAt: string; endAt: string; timezone: string }
  /** True while the period has not ended: its totals are partial. */
  isPartial: boolean
  /** Instant the figures were read at (ISO UTC). */
  asOf: string
  /** Total revenue across the series (consistent with KPI revenue). */
  totalRevenue: number
  /** Concluded sales before refunds. */
  totalGrossRevenue: number
  /** Completed refunds confirmed in the period. */
  totalRefunds: number
  /** Effective sales (concluded, not fully refunded) of the period. */
  totalOrders: number
  /** Concluded sales created in the period, refunded or not (= Σ points.orders). */
  totalGrossOrders: number
  /** Net of effective sales divided by their count (sales-indicators engine). */
  averageTicket: number
  /** D-02: el mismo ticket actualizado a hoy (descuenta devoluciones confirmadas después del corte). */
  currentNetAverageTicket: number
  totalDiscounts: number
  totalTaxes: number
  totalTips: number
  totalDelivery: number
  totalUnitsSold: number
  /** Completed refunds confirmed in the period (count). */
  totalRefundCount: number
  /** Sales whose content was corrected in the period; they count once, with their final value. */
  totalCorrectedSales: number
  /** Final minus previous value of those sales, already inside the gross and net figures. */
  totalCorrections: number
  /** Refunds requested on the period's sales and not confirmed yet (not deducted). */
  pendingRefunds: number
  /** Sales of the period cancelled before/after collection (never revenue). */
  cancelledOrders: number
  /** Sales of the period partially refunded at the cut-off. */
  partiallyRefundedOrders: number
  /** Sales of the period fully refunded at the cut-off. */
  fullyRefundedOrders: number
  /** Solo con métricas pedidas: totales del periodo y del anterior, en el orden pedido. */
  metrics?: MetricTotal[]
  coverage?: MetricCoverage | null
  /** Notas en español sobre métricas no calculables (costo incompleto, mermas, compras). */
  notes?: string[]
}

export type ProfitabilityDimension = 'PRODUCT' | 'CATEGORY'
export type ProfitabilityOrder = 'PROFIT_DESC' | 'PROFIT_ASC' | 'MARGIN_ASC' | 'MARGIN_DESC'

export interface ProfitabilityRow {
  dimension: ProfitabilityDimension
  id: string | null
  name: string | null
  units: number
  revenueExTax: number | null
  cost: number | null
  profit: number | null
  marginPct: number | null
  markupPct: number | null
  profitSharePct: number | null
  unknownCostUnits: number
  belowCost: boolean
  /** Veredicto del motor único de rentabilidad: PROFITABLE | LOW_MARGIN | BREAK_EVEN | LOSS | UNKNOWN. */
  verdict: ProfitVerdict
}

export interface ProfitabilityPage {
  rows: ProfitabilityRow[]
  total: number
  coverage: MetricCoverage | null
  notes: string[]
}

export interface ZonedMonthRange { month: string, startAt: string, endAt: string }

/** Un mes civil (zona del comercio) de la tendencia de rentabilidad de un producto; null = el motor no pudo calcularlo. */
export interface ProductProfitabilityTrendPoint {
  /** AAAA-MM en la zona del comercio. */
  month: string
  startAt: string
  endAt: string
  units: number
  revenueExTax: number | null
  cost: number | null
  profit: number | null
  marginPct: number | null
  verdict: ProfitVerdict
  /** El mes tuvo ventas con impuesto: el ingreso sin impuestos por producto no se puede separar (queda null). */
  taxedPeriod: boolean
}

/** Productos no rentables del periodo (pérdida, punto de equilibrio o margen bajo el objetivo), de mayor a menor pérdida. */
export interface UnprofitableProducts {
  total: number
  /** Productos con ventas en el periodo cuyo veredicto no se puede calcular (impuesto sin base por producto o costo incompleto). */
  unknown: number
  /** El periodo tuvo ventas con impuesto: el ingreso sin impuestos por producto queda null y su veredicto, desconocido. */
  taxedPeriod: boolean
  items: Array<{ id: string, name: string | null, verdict: ProfitVerdict, marginPct: number | null, profit: number | null }>
}

/** Respuesta del diagnóstico (montos en unidades de moneda, igual que la tabla del tablero). */
export interface ProductProfitabilityView {
  productId: string
  productName: string | null
  verdict: ProductProfitAssessment['verdict']
  alert: boolean
  targetMarginPct: number | null
  taxLabel: string | null
  priceIncludesTax: boolean | null
  unit: {
    price: number | null
    base: number | null
    tax: number | null
    cost: number | null
    costSource: ProductProfitAssessment['unit']['costSource']
    profit: number | null
    marginPct: number | null
    markupPct: number | null
    verdict: ProductProfitAssessment['verdict']
  }
  history: { units: number, revenueExTax: number | null, cost: number | null, profit: number | null, marginPct: number | null, markupPct: number | null, verdict: ProductProfitAssessment['verdict'] } | null
  replacement: { cost: number, profit: number | null, marginPct: number | null, verdict: ProductProfitAssessment['verdict'] } | null
  supplierName: string | null
  period: { startAt: string, endAt: string }
  reasons: Array<Omit<ProfitReason, 'amountMinor'> & { amount: number | null }>
  recommendations: Array<{ code: ProfitRecommendation['code'], price: number | null, cost: number | null }>
}

export interface ProfitabilityQuery {
  dimension: ProfitabilityDimension
  order: ProfitabilityOrder
  limit: number
  offset: number
}

/**
 * One category slice of the sales-by-category donut.
 */
export interface CategorySalesSlice {
  categoryId: string | null
  categoryName: string
  revenue: number
  units: number
  /** Share of total revenue in [0, 100], rounded to 2 decimals. */
  percentage: number
}

/**
 * Sales grouped by product category.
 */
export interface SalesByCategory {
  slices: CategorySalesSlice[]
  totalRevenue: number
}

/**
 * One row of the top-products ranking, based on real completed sales.
 */
export interface TopProductSale {
  idProduct: string | null
  productName: string
  image: string | null
  unitsSold: number
  revenue: number
}

/**
 * One recent-order row for the listing table.
 */
export interface RecentOrderRow {
  orderId: string
  /** Human-visible order code (`pCodeRef`). */
  code: string
  /** Primary product name + "+N" summary when the order has several lines. */
  productSummary: string
  /** Count of additional line items beyond the primary product. */
  extraItems: number
  /** ISO UTC creation instant; the client formats it in the business tz. */
  createdAt: string
  /** Raw persisted status state (order_status_types.state). */
  statusState: number
  /** GROSS sale value (before the global discount). */
  total: number
  /** Discount type applied at sale time ('PERCENT' | 'AMOUNT'); null when none. */
  discountType?: string | null
  /** Money actually discounted on the order. */
  discountAmount?: number
  /** Net income of the order (gross - discount). */
  netTotal?: number
}

/**
 * Paginated recent-orders result.
 */
export interface RecentOrdersPage {
  rows: RecentOrderRow[]
  /**
   * Sales matching the filter. Null when counting would scan the period (free-text search
   * without an exact code match): the widget pages with `hasMore` and does not need it.
   */
  total: number | null
  page: number
  pageSize: number
  /** True when at least one more row follows this page (read as LIMIT pageSize + 1). */
  hasMore: boolean
  /** Cursor of the row after this page; null on the last page. */
  nextCursor: string | null
}

/**
 * Port for the commercial dashboard aggregations. Implementations must scope
 * every query to the authenticated tenant and never leak cross-tenant rows.
 */
/** Ventas de UN producto del catálogo en un mes del año (importes en moneda, sin float acumulado fuera de la consulta). */
export interface ProductSalesMonth {
  month: number
  unitsSold: number
  /** Producto + complementos a precio de lista (sin cortesías) de ventas concluidas creadas en el mes. */
  grossRevenue: number
  /** Parte del descuento de cada venta que le corresponde a este producto. */
  discountedRevenue: number
  /** Valor de venta: bruto − descuentos repartidos. NO resta devoluciones (ver `refundedUnits`). */
  soldRevenue: number
  /** Unidades devueltas con devolución confirmada en el mes. */
  refundedUnits: number
}

export interface ProductSalesByMonth {
  productId: string
  year: number
  timezone: string
  /** El año aún no termina: el mes en curso puede cambiar. */
  isPartial: boolean
  months: ProductSalesMonth[]
}

export interface IDashboardCommercialRepository {
  getProductSalesByMonth(productId: string, year: number, timezone: string): Promise<ProductSalesByMonth>
  getSummary(filter: DashboardFilter): Promise<DashboardSummary>
  getSalesTrend(filter: DashboardFilter, metrics?: readonly string[]): Promise<SalesTrend>
  getProfitability(filter: DashboardFilter, query: ProfitabilityQuery): Promise<ProfitabilityPage>
  getProductProfitability(filter: DashboardFilter, productId: string): Promise<ProductProfitabilityView | null>
  getProductOriginProfitability(filter: DashboardFilter, productId: string): Promise<ProductOriginProfitability>
  getProductProfitabilityTrend(productId: string, months: readonly ZonedMonthRange[]): Promise<ProductProfitabilityTrendPoint[]>
  getUnprofitableProducts(filter: DashboardFilter, limit: number): Promise<UnprofitableProducts>
  getSalesByCategory(filter: DashboardFilter): Promise<SalesByCategory>
  getTopProducts(filter: DashboardFilter): Promise<TopProductSale[]>
  getRecentOrders(filter: DashboardFilter): Promise<RecentOrdersPage>
}

/** Resultado analítico de una procedencia: costo de entrada de sus lotes, no el promedio contable. */
export interface ProductOriginProfitabilityRow {
  key: string
  origin: string
  group: string
  supplierId: string | null
  supplierName: string | null
  /** Vendidas menos reintegradas. */
  units: number
  unknownCostUnits: number
  /** Algún lote comprado aún no tiene su factura completa. */
  provisional: boolean
  revenueExTax: number | null
  cost: number | null
  profit: number | null
  marginPct: number | null
}

export interface ProductOriginProfitability {
  /** false: el comercio aún no lleva las existencias por origen. */
  ready: boolean
  rows: ProductOriginProfitabilityRow[]
  /** Ventas sin lote conocido (anteriores a los lotes, o que también gastaron el producto como insumo de un plato): su ingreso no se atribuye. */
  untracedSales: number
  untracedRevenue: number
  /** Ventas del periodo sin impuestos ni complementos, netas de lo devuelto hasta hoy; el motor oficial resta cada devolución en su fecha e incluye complementos. */
  revenueExTax: number
  /** Costo promedio congelado en esas mismas ventas, neto de lo reintegrado hasta hoy y sin complementos. */
  accountingCost: number | null
  accountingProfit: number | null
  analyticCost: number | null
  analyticProfit: number | null
}
