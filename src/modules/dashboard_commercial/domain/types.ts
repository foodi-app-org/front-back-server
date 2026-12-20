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
}

export interface ProfitabilityPage {
  rows: ProfitabilityRow[]
  total: number
  coverage: MetricCoverage | null
  notes: string[]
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
  total: number
  page: number
  pageSize: number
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
  getSalesByCategory(filter: DashboardFilter): Promise<SalesByCategory>
  getTopProducts(filter: DashboardFilter): Promise<TopProductSale[]>
  getRecentOrders(filter: DashboardFilter): Promise<RecentOrdersPage>
}
