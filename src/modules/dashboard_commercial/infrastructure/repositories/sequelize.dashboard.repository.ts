import {
  saleViewsForTenant, salesTotalsInRange, SALE_SLOT_MS, perPartitionSql, salePartitionKeys, saleTimestampSql,
  type SalePartitionTables
} from '../../../status_order/infrastructure/persistence/sale-history.views'

import { QueryTypes } from 'sequelize'

import { CATEGORY_PRODUCT_MODEL } from '../../../category_products/infrastructure/db/sequelize/models/sequelize-model'
import { CLIENTS_TABLE } from '../../../clients/infrastructure/db/sequelize/models/sequelize-table.model'
import { PRODUCT_MODEL } from '../../../products/infrastructure/db/sequelize/models/sequelize-product.model'
import { ORDER_STATUS_TYPE_MODEL } from '../../../status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { GetSalesIndicatorsUseCase } from '../../../sales/application/use-cases/get-sales-indicators.usecase'
import type { SalesIndicators } from '../../../sales/domain/sales-indicators'
import { SequelizeSalesFactsRepository } from '../../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { rollupCategories, rollupProductBuckets, rollupSlots, rollupStatusCounts } from '../../../sales/infrastructure/persistence/sale-rollup'
import { zonedMonthStartsMs } from '../../../../shared/domain/zoned-calendar'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import {
  enumerateBuckets,
  getBucketKey,
  getBucketStatus,
  getPreviousPeriodRange,
  resolveGranularity,
  toStoredUtcFormat
} from '../../../../shared/utils/period-range.utils'
import { divideHalfUp } from '../../../sales/domain/sales-indicators'
import { computeMetrics } from '../../domain/metrics/metric-engine'
import { resolveMetrics } from '../../domain/metrics/metric-registry'
import type { MetricSources } from '../../domain/metrics/metric-sources'
import { createCostMetricSource } from '../metrics/cost-metric-source'
import { createPurchaseMetricSource } from '../metrics/purchase-metric-source'
import { readProfitability } from '../metrics/profitability-reader'
import { createSalesMetricSource } from '../metrics/sales-metric-source'
import { createWriteOffMetricSource } from '../metrics/write-off-metric-source'
import { buildKpiMetric, revenueExcludingTaxMinor, roundMoney, toMinor } from '../../application/kpi.math'
import { RECENT_ORDERS_SORT_ALLOWLIST } from '../../application/filters.validator'
import {
  CategorySalesSlice,
  DashboardFilter,
  DashboardSummary,
  IDashboardCommercialRepository,
  ProductSalesByMonth,
  ProfitabilityDimension,
  ProfitabilityPage,
  ProfitabilityQuery,
  RecentOrdersPage,
  RecentOrderRow,
  SalesByCategory,
  SalesTrend,
  TopProductSale,
  TrendPoint
} from '../../domain/types'

/** A completed order (CONCLUIDA) has `order_status_types.state = 4`. */
const ORDER_STATE_CONCLUDED = 4

/** Active client state (`clients.clState = 1`). */
const CLIENT_STATE_ACTIVE = 1

/** Active product state (`product_models.pState = 1`). */
const PRODUCT_STATE_ACTIVE = 1

/** Hard cap for the top-products ranking. */
const TOP_PRODUCTS_LIMIT = 10

/** Category bucket used when a product has no category. */
const UNCATEGORIZED = 'Sin categoría'

/** Completed refund status (`sale_refunds.status`). */
const REFUND_STATUS_COMPLETED = 'COMPLETED'

/**
 * A concluded sale, dated on its creation. Every amount is an exact integer in
 * minor units (centavos), rounded once in SQL from the decimal columns.
 */
type SaleEvent = {
  createdAt: string | Date
  /** Sales aggregated in this event (a 15-minute slot); amounts are their sums. */
  count: number
  /** Recognized merchandise after discount (ORIGINAL_MINOR_SQL). */
  originalMinor: bigint
  discountMinor: bigint
  /** Merchandise tax: included + added (same expression as taxCollectedMinor). */
  taxMinor: bigint
  tipMinor: bigint
  deliveryMinor: bigint
  units: number
}

/**
 * A completed refund, dated on its confirmation (accounting rule: a refund
 * reduces the period in which it happens, never rewrites the past).
 */
type RefundEvent = {
  confirmedAt: string | Date
  amountMinor: bigint
  taxMinor: bigint
}

type RevenueEvents = { sales: SaleEvent[]; refunds: RefundEvent[] }

/** Exact bucket accumulator; converted to major units once, on output. */
type BucketMinor = {
  gross: bigint
  refunds: bigint
  discounts: bigint
  tax: bigint
  tips: bigint
  delivery: bigint
  orders: number
  units: number
  refundCount: number
}

const emptyBucket = (): BucketMinor => ({
  gross: 0n, refunds: 0n, discounts: 0n, tax: 0n, tips: 0n, delivery: 0n, orders: 0, units: 0, refundCount: 0
})

/** Integer minor units from a SQL integer (number, string or null); null → 0. */
const sqlMinor = (value: number | string | null | undefined): bigint =>
  value === null || value === undefined || value === '' ? 0n : BigInt(String(value).split('.')[0])

/**
 * Normalizes a DB `createdAt` value into an ISO-8601 UTC string.
 */
const normalizeToIso = (value: string | Date): string => {
  if (value instanceof Date) return value.toISOString()

  const raw = String(value).trim()
  const normalized = raw
    .replace(' ', 'T')
    .replace(' +00:00', 'Z')
    .replace('+00:00', 'Z')

  const parsed = new Date(normalized)

  return Number.isNaN(parsed.getTime())
    ? raw
    : parsed.toISOString()
}

/**
 * Sequelize-backed implementation of the commercial dashboard aggregations.
 *
 * Financial rules:
 *
 * - totalProductsPrice: gross sale value, before discount.
 * - discountAmount: actual monetary discount.
 * - netTotal: final sale value after discount.
 *
 * For new orders, netTotal is the authoritative source of revenue.
 * For legacy orders without netTotal, revenue is reconstructed from
 * line items and discountAmount.
 *
 * Category and product reports allocate the order discount proportionally
 * across their corresponding gross revenue.
 */
export class SequelizeDashboardCommercialRepository
implements IDashboardCommercialRepository {
  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  /** @returns The shared Sequelize instance, or throws when unavailable. */
  private getSequelize() {
    const sequelize = models.Product.sequelize

    if (!sequelize) {
      throw new Error('Sequelize instance is not available')
    }

    return sequelize
  }

  /** @returns Fully-qualified, quoted tenant table identifier. */
  private table(name: string): string {
    return `"${this.tenant}.${name}"`
  }

  /** Query port over this tenant's tables, for the partition helpers of the sale history. */
  private port () {
    const sequelize = this.getSequelize()
    return {
      query: async (sql: string, params?: Record<string, unknown>) =>
        await sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
      table: (name: string) => this.table(name)
    }
  }

  private async concludedStatusIds (): Promise<string[]> {
    return (await this.port().query(
      `SELECT "idStatus" FROM ${this.table(ORDER_STATUS_TYPE_MODEL)} WHERE "state" = :concluded`,
      { concluded: ORDER_STATE_CONCLUDED }
    ) as Array<{ idStatus: string }>).map(row => row.idStatus)
  }

  /**
   * Concluded sales created in [startAt, endAt): bounds in epoch ms, concluded status ids and the
   * partitions that hold the range (none when no status is concluded).
   */
  private async periodScope (startAt: string, endAt: string) {
    const fromMs = Date.parse(startAt)
    const toMs = Date.parse(endAt)
    const concludedIds = await this.concludedStatusIds()
    const keys = concludedIds.length ? await salePartitionKeys(this.port(), { fromMs, toMs }) : []

    return { fromMs, toMs, concludedIds, keys }
  }

  /**
   * Concluded sales of the period inside one partition (`orderId` = header key), read from
   * sale_index through its status + period index. Params: :concludedIds, :fromMs, :toMs.
   */
  private static ordersInRangeSql (p: SalePartitionTables): string {
    return `
        SELECT s."saleNo" AS "orderId",
          -- Neto de MERCANCÍA: netTotal incluye el impuesto excluido (taxAddedTotal, TAX-2.3), que no es
          -- venta de producto. NULL se conserva (venta legacy → reconstrucción por discountAmount).
          s."netTotal" - COALESCE(s."taxAddedTotal", 0) AS "netTotal",
          COALESCE(s."discountAmount", 0) AS "discountAmount"
        FROM ${p.index} i
        INNER JOIN ${p.sale} s ON s."saleNo" = i."saleNo"
        WHERE i."idStatus" IN (:concludedIds) AND i."partitionKey" = '${p.key}'
          AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs`
  }

  /** Share of the order's merchandise net in its gross components (same rule as before partitions). */
  private static readonly NET_RATIO_SQL = `
          CASE
            WHEN COALESCE(ot."grossTotal", 0) <= 0 THEN 1
            -- Prefer persisted netTotal.
            WHEN o."netTotal" IS NOT NULL THEN
              CASE
                WHEN o."netTotal" <= 0 THEN 0
                WHEN o."netTotal" >= ot."grossTotal" THEN 1
                ELSE (1.0 * o."netTotal") / ot."grossTotal"
              END
            -- Legacy fallback using discountAmount.
            ELSE
              CASE
                WHEN COALESCE(o."discountAmount", 0) <= 0 THEN 1
                WHEN o."discountAmount" >= ot."grossTotal" THEN 0
                ELSE (1.0 * (ot."grossTotal" - o."discountAmount")) / ot."grossTotal"
              END
          END`

  /**
   * Loads concluded sales (one row per order) created within a half-open range.
   *
   * Merchandise uses ORIGINAL_MINOR_SQL, the same recognized amount as the
   * sales-indicators engine, so the trend points add up to the KPIs. Tip and
   * delivery are separate charges: they are never part of the merchandise.
   */
  private async loadOrdersInRange(
    startAt: string,
    endAt: string
  ): Promise<SaleEvent[]> {
    // Stored totals per 15-minute slot (sale-rollup.ts: dirty slots and partial edges are computed
    // live, so the figures are exact); the trend maps slots to its buckets. Re-reading every sale
    // and its lines took 5.5 s cold for a year of 416 k sales.
    const rows = await rollupSlots(this.port(), {
      fromMs: Date.parse(startAt),
      toMs: Date.parse(endAt),
      statusIds: await this.concludedStatusIds()
    })

    return rows.map(row => ({
      createdAt: new Date(row.slot * SALE_SLOT_MS),
      count: row.sales,
      originalMinor: row.originalMinor,
      // A stored negative discount is invalid data, never a surcharge (clamped per sale).
      discountMinor: row.discountMinor,
      taxMinor: row.taxMinor,
      tipMinor: row.tipMinor,
      deliveryMinor: row.deliveryMinor,
      units: row.units
    }))
  }

  /**
   * Completed refunds of CONCLUDED sales, confirmed within a half-open range.
   * Accounting only applies to concluded sales; the other order states are
   * internal to the store and never carry money. A pending or cancelled
   * refund is not read here: it never reduces confirmed revenue.
   */
  private async loadRefundsInRange(
    startAt: string,
    endAt: string
  ): Promise<RefundEvent[]> {
    const rows = await this.getSequelize().query<{
      confirmedAt: string | Date
      amountMinor: number | string
      taxMinor: number | string | null
    }>(
      `
      SELECT
        r."confirmedAt" AS "confirmedAt",
        r."amountMinor" AS "amountMinor",
        (
          SELECT COALESCE(SUM(COALESCE(i."taxAmountMinor", 0)), 0)
          FROM ${this.table('sale_refund_items')} i
          WHERE i."refundId" = r."id"
        ) AS "taxMinor"
      FROM ${this.table('sale_refunds')} r
      INNER JOIN ${(await saleViewsForTenant(this.tenant)).saleIndex} o
        ON o."stPId" = r."saleId"
      INNER JOIN ${this.table(ORDER_STATUS_TYPE_MODEL)} t
        ON o."idStatus" = t."idStatus"
      WHERE r."status" = :completed
        AND t."state" = :concluded
        AND r."confirmedAt" >= :startAt
        AND r."confirmedAt" < :endAt
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          completed: REFUND_STATUS_COMPLETED,
          concluded: ORDER_STATE_CONCLUDED,
          // sale_refunds.confirmedAt is written as ISO-8601 (`…T…Z`), unlike
          // orders.createdAt. SQLite compares dates as text, so the bounds
          // must use the same format as the column.
          startAt: new Date(startAt).toISOString(),
          endAt: new Date(endAt).toISOString()
        }
      }
    )

    return rows.map(row => ({
      confirmedAt: row.confirmedAt,
      amountMinor: sqlMinor(row.amountMinor),
      taxMinor: sqlMinor(row.taxMinor)
    }))
  }

  /** Sales and refunds of a period: the two streams behind every trend figure. */
  private async loadRevenueEvents(
    startAt: string,
    endAt: string
  ): Promise<RevenueEvents> {
    const [sales, refunds] = await Promise.all([
      this.loadOrdersInRange(startAt, endAt),
      this.loadRefundsInRange(startAt, endAt)
    ])
    return { sales, refunds }
  }

  /** Counts active catalog products as of now (no temporal dimension). */
  private async countCatalogProducts(): Promise<number> {
    const sequelize = this.getSequelize()

    const rows = await sequelize.query<{
      total: number | string | null
    }>(
      `
      SELECT COUNT(*) AS "total"
      FROM ${this.table(PRODUCT_MODEL)}
      WHERE "pState" = :active;
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          active: PRODUCT_STATE_ACTIVE
        }
      }
    )

    return Number(rows[0]?.total ?? 0)
  }

  /**
   * Counts active clients, optionally created within a range.
   *
   * LIMITATION:
   * There is no order<->client relation in the schema, so this is
   * an approximation of active customers, not customers with purchases.
   */
  private async countClients(
    startAt?: string,
    endAt?: string
  ): Promise<number> {
    const sequelize = this.getSequelize()
    const scoped = Boolean(startAt && endAt)

    const rows = await sequelize.query<{
      total: number | string | null
    }>(
      `
      SELECT COUNT(*) AS "total"
      FROM ${this.table(CLIENTS_TABLE)}
      WHERE "clState" = :active
      ${scoped
        ? 'AND "createdAt" >= :startAt AND "createdAt" < :endAt'
        : ''};
      `,
      {
        type: QueryTypes.SELECT,
        replacements: scoped
          ? {
              active: CLIENT_STATE_ACTIVE,
              startAt: toStoredUtcFormat(startAt!),
              endAt: toStoredUtcFormat(endAt!)
            }
          : {
              active: CLIENT_STATE_ACTIVE
            }
      }
    )

    return Number(rows[0]?.total ?? 0)
  }

  /**
   * Buckets sales (by creation) and refunds (by confirmation) into a trend
   * series in the business timezone. Sums are exact integers in minor units;
   * the conversion to major units happens once per figure, on output.
   */
  private bucketTrend(
    events: RevenueEvents,
    filter: DashboardFilter,
    now: Date = new Date()
  ): {
    points: TrendPoint[]
    granularity: SalesTrend['granularity']
  } {
    const range = {
      startAt: filter.startAt,
      endAt: filter.endAt
    }

    const granularity = resolveGranularity(range, filter.granularity)
    const map = new Map<string, BucketMinor>()

    // Pre-seed every bucket so the series spans the whole period.
    for (const key of enumerateBuckets(range, granularity, filter.timezone)) {
      map.set(key, emptyBucket())
    }

    const bucketOf = (instant: string | Date): BucketMinor | null => {
      const key = getBucketKey(
        typeof instant === 'string' ? normalizeToIso(instant) : instant,
        granularity,
        filter.timezone
      )
      if (!key) return null
      const existing = map.get(key)
      if (existing) return existing
      const created = emptyBucket()
      map.set(key, created)
      return created
    }

    for (const sale of events.sales) {
      const bucket = bucketOf(sale.createdAt)
      if (!bucket) continue
      bucket.gross += sale.originalMinor
      bucket.discounts += sale.discountMinor
      bucket.tax += sale.taxMinor
      bucket.tips += sale.tipMinor
      bucket.delivery += sale.deliveryMinor
      bucket.orders += sale.count
      bucket.units += Number.isFinite(sale.units) ? sale.units : 0
    }

    for (const refund of events.refunds) {
      const bucket = bucketOf(refund.confirmedAt)
      if (!bucket) continue
      bucket.refunds += refund.amountMinor
      bucket.tax -= refund.taxMinor
      bucket.refundCount += 1
    }

    const cop = SequelizeDashboardCommercialRepository.cop
    const points = Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucket, sum]): TrendPoint => ({
        bucket,
        revenue: cop(sum.gross - sum.refunds),
        orders: sum.orders,
        grossRevenue: cop(sum.gross),
        refunds: cop(sum.refunds),
        refundCount: sum.refundCount,
        discounts: cop(sum.discounts),
        taxes: cop(sum.tax),
        tips: cop(sum.tips),
        delivery: cop(sum.delivery),
        unitsSold: sum.units,
        averageTicket: cop(divideHalfUp(sum.gross, BigInt(sum.orders))),
        status: getBucketStatus(bucket, granularity, filter.timezone, now)
      }))

    return {
      points,
      granularity
    }
  }

  /** Totals come from the sales-indicators engine (single source of truth). */
  private indicators (startAt: string, endAt: string, asOf: 'NOW' | 'PERIOD_CLOSE' = 'NOW'): Promise<SalesIndicators> {
    return new GetSalesIndicatorsUseCase(new SequelizeSalesFactsRepository(removeTenantPrefix(this.tenant)))
      .execute({ startAt, endAt }, asOf)
  }

  /**
   * D-02: indicadores del periodo AL CORTE (un periodo cerrado no cambia por devoluciones posteriores, que cuentan en
   * el periodo de su confirmación) y, aparte, el mismo grupo de ventas actualizado a hoy. Una sola lectura.
   */
  private indicatorsAtCloseAndNow (startAt: string, endAt: string): Promise<{ atClose: SalesIndicators, now: SalesIndicators }> {
    return new GetSalesIndicatorsUseCase(new SequelizeSalesFactsRepository(removeTenantPrefix(this.tenant)))
      .executeAtCloseAndNow({ startAt, endAt })
  }

  private static cop (minor: bigint): number {
    return Number(minor) / 100
  }

  /**
   * ACC-1: impuesto recaudado neto del periodo, en centavos. Suma el snapshot fiscal de las ventas
   * concluidas creadas en el periodo (IVA/INC incluido + excluido) y resta el impuesto devuelto en
   * las devoluciones completadas confirmadas en el periodo (misma regla de periodo que el neto).
   * NO resta `taxDeliveryTotal`: el neto de la venta (`netTotal`, ORIGINAL_MINOR_SQL) es solo
   * mercancía y no incluye el domicilio; restar su impuesto subestimaría el ingreso (o lo volvería
   * negativo). Fechas: ventas en el formato de `createdAt` y devoluciones en ISO, igual que
   * loadRevenueEvents (cada columna se compara en su propio formato de texto en SQLite).
   * Ventas sin versión fiscal: columnas NULL → 0.
   */
  async taxCollectedMinor(startAt: string, endAt: string): Promise<bigint> {
    const sequelize = this.getSequelize()
    const [sales, refunds] = await Promise.all([
      this.concludedStatusIds().then(async statusIds => await salesTotalsInRange(this.port(), {
        fromMs: Date.parse(startAt),
        toMs: Date.parse(endAt),
        statusIds,
        sums: `SUM(CAST(ROUND(100 * (COALESCE(o."taxIncludedTotal", 0) + COALESCE(o."taxAddedTotal", 0))) AS BIGINT)) AS "taxMinor"`
      })),
      sequelize.query<{ taxMinor: number | string | null }>(
        `
        SELECT COALESCE(SUM(COALESCE(i."taxAmountMinor", 0)), 0) AS "taxMinor"
        FROM ${this.table('sale_refund_items')} i
        INNER JOIN ${this.table('sale_refunds')} r ON r."id" = i."refundId"
        INNER JOIN ${(await saleViewsForTenant(this.tenant)).saleIndex} o ON o."stPId" = r."saleId"
        INNER JOIN ${this.table(ORDER_STATUS_TYPE_MODEL)} t ON o."idStatus" = t."idStatus"
        WHERE r."status" = :completed
          AND t."state" = :concluded
          AND r."confirmedAt" >= :startAt
          AND r."confirmedAt" < :endAt;
        `,
        {
          type: QueryTypes.SELECT,
          replacements: {
            completed: REFUND_STATUS_COMPLETED,
            concluded: ORDER_STATE_CONCLUDED,
            startAt: new Date(startAt).toISOString(),
            endAt: new Date(endAt).toISOString()
          }
        }
      )
    ])
    const sold = sales.reduce((sum, row) => sum + toMinor(row.taxMinor as never), 0n)
    return sold - toMinor(refunds[0]?.taxMinor)
  }

  async getSummary(
    filter: DashboardFilter
  ): Promise<DashboardSummary> {
    const previous = getPreviousPeriodRange({
      startAt: filter.startAt,
      endAt: filter.endAt
    }, filter.timezone)

    const [
      currentOrders,
      currentBoth,
      prev,
      catalogProducts,
      activeClients,
      currentTaxMinor,
      prevTaxMinor
    ] = await Promise.all([
      this.loadRevenueEvents(
        filter.startAt,
        filter.endAt
      ),
      this.indicatorsAtCloseAndNow(filter.startAt, filter.endAt),
      // The comparison period is read as it closed: a refund confirmed today of a sale of
      // that period must not rewrite its count (it already shows in today's refunds).
      this.indicators(previous.startAt, previous.endAt, 'PERIOD_CLOSE'),
      this.countCatalogProducts(),
      this.countClients(),
      this.taxCollectedMinor(filter.startAt, filter.endAt),
      this.taxCollectedMinor(previous.startAt, previous.endAt)
    ])
    const cop = SequelizeDashboardCommercialRepository.cop
    const current = currentBoth.atClose

    const { points } = this.bucketTrend(
      currentOrders,
      filter
    )

    return {
      revenue: buildKpiMetric(
        cop(current.netSalesAmountMinor),
        cop(prev.netSalesAmountMinor)
      ),

      revenueExcludingTax: buildKpiMetric(
        cop(revenueExcludingTaxMinor(current.netSalesAmountMinor, currentTaxMinor)),
        cop(revenueExcludingTaxMinor(prev.netSalesAmountMinor, prevTaxMinor))
      ),

      grossRevenue: buildKpiMetric(
        cop(current.grossSalesAmountMinor),
        cop(prev.grossSalesAmountMinor)
      ),

      refunds: buildKpiMetric(
        cop(current.refundAmountMinor),
        cop(prev.refundAmountMinor)
      ),

      orders: buildKpiMetric(
        current.effectiveSalesCount,
        prev.effectiveSalesCount
      ),

      grossOrders: buildKpiMetric(
        current.grossSalesCount,
        prev.grossSalesCount
      ),

      fullyRefundedOrders: buildKpiMetric(
        current.fullyRefundedSalesCount,
        prev.fullyRefundedSalesCount
      ),

      averageTicket: buildKpiMetric(
        cop(current.averageTicketMinor),
        cop(prev.averageTicketMinor)
      ),

      // Neto actualizado a hoy de las ventas del periodo (descuenta devoluciones confirmadas después del corte).
      currentNetAverageTicket: buildKpiMetric(
        cop(currentBoth.now.averageTicketMinor),
        null
      ),

      products: buildKpiMetric(
        catalogProducts,
        null
      ),

      activeCustomers: buildKpiMetric(
        activeClients,
        null
      ),

      revenueSparkline: points.map(
        (point) => point.revenue
      ),

      ordersSparkline: points.map(
        (point) => point.orders
      ),

      range: {
        startAt: filter.startAt,
        endAt: filter.endAt,
        timezone: filter.timezone
      }
    }
  }

  async getSalesTrend(
    filter: DashboardFilter,
    metrics?: readonly string[]
  ): Promise<SalesTrend> {
    // Ids validados contra el registro antes de leer nada (desconocido o no disponible → error).
    const definitions = metrics?.length ? resolveMetrics(metrics) : []
    const now = new Date()
    const previous = getPreviousPeriodRange({
      startAt: filter.startAt,
      endAt: filter.endAt
    }, filter.timezone)

    const [events, previousEvents, both] = await Promise.all([
      this.loadRevenueEvents(filter.startAt, filter.endAt),
      this.loadRevenueEvents(previous.startAt, previous.endAt),
      this.indicatorsAtCloseAndNow(filter.startAt, filter.endAt)
    ])
    const totals = both.atClose

    const { points, granularity } = this.bucketTrend(events, filter, now)
    // Same granularity as the current series so both align by index.
    const { points: previousPoints } = this.bucketTrend(
      previousEvents,
      { ...filter, startAt: previous.startAt, endAt: previous.endAt, granularity },
      now
    )

    const cop = SequelizeDashboardCommercialRepository.cop
    const sum = (pick: (event: SaleEvent) => bigint): bigint =>
      events.sales.reduce((total, sale) => total + pick(sale), 0n)
    const refundedTax = events.refunds.reduce((total, refund) => total + refund.taxMinor, 0n)

    // Sin métricas pedidas: `extra` es null y la respuesta es la de siempre (sin consultas adicionales).
    const extra = definitions.length
      ? await computeMetrics({
        definitions,
        sources: this.metricSources(filter, events, previousEvents),
        current: { range: { startAt: filter.startAt, endAt: filter.endAt }, buckets: points.map(({ bucket, status }) => ({ bucket, status })) },
        previous: { range: { startAt: previous.startAt, endAt: previous.endAt }, buckets: previousPoints.map(({ bucket, status }) => ({ bucket, status })) },
        granularity,
        timezone: filter.timezone
      })
      : null

    return {
      granularity,
      points: extra ? points.map((point, index) => ({ ...point, metrics: extra.points[index] })) : points,
      previousPoints: extra ? previousPoints.map((point, index) => ({ ...point, metrics: extra.previousPoints[index] })) : previousPoints,
      ...(extra ? { metrics: extra.totals, coverage: extra.coverage, notes: extra.notes } : {}),
      range: { startAt: filter.startAt, endAt: filter.endAt, timezone: filter.timezone },
      previousRange: { startAt: previous.startAt, endAt: previous.endAt, timezone: filter.timezone },
      isPartial: now.getTime() < Date.parse(filter.endAt),
      asOf: now.toISOString(),
      totalRevenue: cop(totals.netSalesAmountMinor),
      totalGrossRevenue: cop(totals.grossSalesAmountMinor),
      totalRefunds: cop(totals.refundAmountMinor),
      totalOrders: totals.effectiveSalesCount,
      totalGrossOrders: totals.grossSalesCount,
      averageTicket: cop(totals.averageTicketMinor),
      currentNetAverageTicket: cop(both.now.averageTicketMinor),
      totalDiscounts: cop(sum(sale => sale.discountMinor)),
      totalTaxes: cop(sum(sale => sale.taxMinor) - refundedTax),
      totalTips: cop(sum(sale => sale.tipMinor)),
      totalDelivery: cop(sum(sale => sale.deliveryMinor)),
      totalUnitsSold: events.sales.reduce((total, sale) => total + sale.units, 0),
      totalRefundCount: totals.refundCount,
      pendingRefunds: cop(totals.pendingRefundAmountMinor),
      cancelledOrders: totals.cancelledSalesCount,
      partiallyRefundedOrders: totals.partiallyRefundedSalesCount,
      fullyRefundedOrders: totals.fullyRefundedSalesCount
    }
  }

  /** Fuentes de métricas del comercio; el motor solo llama a las que piden las métricas seleccionadas. */
  private metricSources (
    filter: DashboardFilter,
    events: RevenueEvents,
    previousEvents: RevenueEvents
  ): MetricSources {
    const storeId = removeTenantPrefix(this.tenant)

    return {
      // Reutiliza lo ya cargado para la serie base: no hay segunda lectura de ventas.
      sales: createSalesMetricSource(async range => range.startAt === filter.startAt ? events : previousEvents),
      cost: createCostMetricSource(storeId),
      purchases: createPurchaseMetricSource(storeId),
      writeOffs: createWriteOffMetricSource(storeId)
    }
  }

  /** Rentabilidad bruta por producto o categoría (consulta pesada: costo en vivo; no se usa en la gráfica). */
  async getProfitability (filter: DashboardFilter, query: ProfitabilityQuery): Promise<ProfitabilityPage> {
    return await readProfitability({
      storeId: removeTenantPrefix(this.tenant),
      tenant: this.tenant,
      sequelize: this.getSequelize(),
      port: this.port(),
      concludedStatusIds: async () => await this.concludedStatusIds(),
      table: name => this.table(name),
      namesOf: async (dimension, ids) => await this.dimensionNames(dimension, ids)
    }, { startAt: filter.startAt, endAt: filter.endAt }, query)
  }

  private async dimensionNames (dimension: ProfitabilityDimension, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map()
    if (dimension === 'PRODUCT') {
      const rows = await models.Product.schema(this.tenant).findAll({ attributes: ['pId', 'pName'], where: { pId: ids }, raw: true }) as unknown as Array<{ pId: string, pName: string }>

      return new Map(rows.map(row => [String(row.pId), String(row.pName)]))
    }
    const rows = await models.CategoryProduct.schema(this.tenant).findAll({ attributes: ['carProId', 'pName'], where: { carProId: ids }, raw: true }) as unknown as Array<{ carProId: string, pName: string }>

    return new Map(rows.map(row => [String(row.carProId), String(row.pName)]))
  }

  /**
   * Sales by category.
   *
   * Each order's discount is distributed proportionally
   * between the categories participating in that order.
   *
   * The stored netTotal takes priority over discountAmount
   * to keep category revenue aligned with the order header.
   */
  /**
   * Refunded sold lines CONFIRMED in [:refundStart, :refundEnd), as negative
   * units and revenue on the line's product and category. Same period rule as
   * the revenue KPI: a refund reduces the period in which it is confirmed.
   * The item amount is already net of discount (allocated by the refund
   * engine), so it is subtracted as is. Only refunds of concluded sales.
   */
  /**
   * Completed refunds confirmed in the period, one negative row per refunded line, partition by
   * partition (only those holding a refunded sale). Params: :concluded, :refundStart, :refundEnd.
   */
  private async refundedLinesSql (filter: DashboardFilter): Promise<string> {
    const { refundStart, refundEnd } = SequelizeDashboardCommercialRepository.refundBounds(filter)
    const port = this.port()
    const keys = await salePartitionKeys(port, { refundsFrom: refundStart, refundsTo: refundEnd })

    return await perPartitionSql(port, keys, p => `
      SELECT
        l."lineId" AS "idProduct",
        COALESCE(l."name", pr."pName", 'Producto') AS "productName",
        pr."ProImage" AS "image",
        COALESCE(l."categoryId", pr."carProId") AS "catId",
        COALESCE(catSold."pName", catCat."pName") AS "categoryName",
        -COALESCE(i."quantity", 0) AS "units",
        -(COALESCE(i."amountMinor", 0) / 100.0) AS "revenue"
      FROM ${this.table('sale_refunds')} r
      INNER JOIN ${this.table('sale_refund_items')} i ON i."refundId" = r."id"
      INNER JOIN ${p.index} ro ON ro."saleId" = r."saleId" AND ro."partitionKey" = '${p.key}'
      INNER JOIN ${this.table(ORDER_STATUS_TYPE_MODEL)} rt ON rt."idStatus" = ro."idStatus"
      INNER JOIN ${p.line} l ON l."lineId" = i."shoppingCartId"
      LEFT JOIN ${this.table(PRODUCT_MODEL)} pr ON pr."pId" = l."lineId"
      LEFT JOIN ${this.table(CATEGORY_PRODUCT_MODEL)} catSold ON catSold."carProId" = l."categoryId"
      LEFT JOIN ${this.table(CATEGORY_PRODUCT_MODEL)} catCat ON catCat."carProId" = pr."carProId"
      WHERE r."status" = 'COMPLETED' AND rt."state" = :concluded
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd`,
    `SELECT NULL AS "idProduct", NULL AS "productName", NULL AS "image", NULL AS "catId", NULL AS "categoryName",
        0 AS "units", 0 AS "revenue" WHERE 1 = 0`)
  }

  /** sale_refunds.confirmedAt is ISO-8601 text in SQLite: bind the bounds in that format. */
  private static refundBounds (filter: DashboardFilter) {
    return { refundStart: new Date(filter.startAt).toISOString(), refundEnd: new Date(filter.endAt).toISOString() }
  }

  async getSalesByCategory(
    filter: DashboardFilter
  ): Promise<SalesByCategory> {
    const sequelize = this.getSequelize()

    // Sold merchandise per category from the sale rollup, in cents: each sale's net is split among
    // its categories by largest remainder, so the categories add up exactly to the sales' net.
    const [sold, refunded] = await Promise.all([
      this.concludedStatusIds().then(async statusIds => await rollupCategories(this.port(), {
        fromMs: Date.parse(filter.startAt), toMs: Date.parse(filter.endAt), statusIds
      })),
      this.refundedLinesSql(filter).then(async sql => await sequelize.query<{
        catId: string | null
        categoryName: string | null
        units: number | string | null
        revenue: number | string | null
      }>(sql, {
        type: QueryTypes.SELECT,
        replacements: { concluded: ORDER_STATE_CONCLUDED, ...SequelizeDashboardCommercialRepository.refundBounds(filter) }
      }))
    ])

    // Sold lines keep the category id they were sold with; it is resolved against the catalog now
    // (a deleted category falls into "Sin categoría", as before).
    const ids = sold.map(row => row.categoryId).filter(id => id !== '')
    const names = new Map((ids.length
      ? await sequelize.query<{ carProId: string, pName: string | null }>(
        `SELECT "carProId", "pName" FROM ${this.table(CATEGORY_PRODUCT_MODEL)} WHERE "carProId" IN (:ids)`,
        { type: QueryTypes.SELECT, replacements: { ids } })
      : []).map(row => [row.carProId, row.pName]))

    const byCategory = new Map<string, { categoryId: string | null, categoryName: string | null, cents: bigint, units: number }>()
    const add = (categoryId: string | null, categoryName: string | null, cents: bigint, units: number): void => {
      const key = categoryId ?? ''
      const acc = byCategory.get(key)
      if (acc) { acc.cents += cents; acc.units += units; acc.categoryName ??= categoryName; return }
      byCategory.set(key, { categoryId, categoryName, cents, units })
    }
    for (const row of sold) {
      const known = row.categoryId !== '' && names.has(row.categoryId)
      add(known ? row.categoryId : null, known ? names.get(row.categoryId) ?? null : null, row.netMinor, row.units)
    }
    // Refund amounts are integer cents (amountMinor / 100 in SQL): back to cents without loss.
    for (const row of refunded) add(row.categoryName === null ? null : row.catId, row.categoryName, BigInt(Math.round(Number(row.revenue ?? 0) * 100)), Number(row.units ?? 0))

    const slicesRaw = [...byCategory.values()].map((row) => ({
      categoryId: row.categoryId,
      categoryName: row.categoryName ?? UNCATEGORIZED,
      revenue: SequelizeDashboardCommercialRepository.cop(row.cents),
      units: row.units
    }))

    const totalRevenue = roundMoney(
      slicesRaw.reduce(
        (acc, item) => acc + item.revenue,
        0
      )
    )

    const slices: CategorySalesSlice[] = slicesRaw
      .map((item) => ({
        ...item,
        percentage:
          totalRevenue > 0
            ? Math.round(
                (item.revenue / totalRevenue) * 10000
              ) / 100
            : 0
      }))
      .sort((a, b) => b.revenue - a.revenue)

    return {
      slices,
      totalRevenue
    }
  }

  /**
   * Top products.
   *
   * Product and extra revenue are grouped by parent product.
   * Each product receives its proportional share of the order discount.
   *
   * IMPORTANT:
   * The category filter is applied AFTER calculating the proportional
   * discount, so filtering a category does not redistribute the discount
   * incorrectly among only the visible products.
   */
  /**
   * Ventas mensuales de un producto del catálogo, ANTES de devoluciones. La línea vendida es una copia
   * (`products_sold`) cuyo `optionalProductId` apunta al original; las ventas antiguas sin copia usan el id directo.
   * Suma el producto y sus complementos de ventas concluidas por mes de creación en la zona del negocio:
   * - a valor de venta: el descuento de la venta se reparte entre sus líneas (misma regla que "Top productos"),
   *   el IVA excluido no cuenta y las cortesías (`free`) valen 0, igual que en el total de la venta;
   * - las devoluciones se informan en UNIDADES (mes de confirmación). No se restan en dinero a propósito:
   *   `sale_refund_items.amountMinor` incluye el IVA excluido y el valor de venta no, así que restarlos mezclaría bases.
   */
  /**
   * Monthly sales of one product in the business zone. Sold units and money come from the product
   * rollup (sale-rollup.ts: one primary-key range of the product, dirty slots computed live), so
   * the cost does not grow with the number of sales or with the lines of a sale. Same rule as
   * "Top productos": each line or extra keeps round(gross × merchandise net / order gross), the
   * ratio clamped to [0, 1]. Refunded units are read live by confirmation date (few rows).
   */
  async getProductSalesByMonth(productId: string, year: number, timezone: string): Promise<ProductSalesByMonth> {
    const starts = zonedMonthStartsMs(year, timezone)
    // A slot belongs to the month of its start (every real zone starts months on slot boundaries).
    const thresholds = starts.map(ms => Math.ceil(ms / SALE_SLOT_MS))
    const bucketOfSlot = (slot: number): number | null => {
      if (slot < thresholds[0] || slot >= thresholds[12]) return null
      let month = 1
      while (slot >= thresholds[month]) month++
      return month
    }
    const bucket = (slot: string): string =>
      `CASE ${thresholds.slice(1, 12).map((t, i) => `WHEN ${slot} < ${t} THEN ${i + 1}`).join(' ')} ELSE 12 END`
    const port = this.port()
    const concludedIds = await this.concludedStatusIds()
    const sold = await rollupProductBuckets(port, {
      fromMs: thresholds[0] * SALE_SLOT_MS, toMs: thresholds[12] * SALE_SLOT_MS, statusIds: concludedIds, productId, bucket, bucketOfSlot
    })

    const refundStart = new Date(starts[0]).toISOString()
    const refundEnd = new Date(starts[12]).toISOString()
    const refundKeys = await salePartitionKeys(port, { refundsFrom: refundStart, refundsTo: refundEnd })
    const refundsSql = await perPartitionSql(port, refundKeys, p => `
        SELECT r."confirmedAt" AS "confirmedAt", COALESCE(ri."quantity", 0) AS "units"
        FROM ${this.table('sale_refunds')} r
        INNER JOIN ${this.table('sale_refund_items')} ri ON ri."refundId" = r."id"
        INNER JOIN ${p.index} ro ON ro."saleId" = r."saleId" AND ro."partitionKey" = '${p.key}'
        INNER JOIN ${this.table(ORDER_STATUS_TYPE_MODEL)} rt ON rt."idStatus" = ro."idStatus"
        INNER JOIN ${p.line} l ON l."lineId" = ri."shoppingCartId"
        WHERE r."status" = :completed AND rt."state" = :concluded
          AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
          AND l."productId" = :productId`, 'SELECT NULL AS "confirmedAt", NULL AS "units" WHERE 1 = 0')
    const refunds = await this.getSequelize().query<{ confirmedAt: unknown, units: number | string | null }>(refundsSql, {
      type: QueryTypes.SELECT,
      replacements: { productId, completed: REFUND_STATUS_COMPLETED, concluded: ORDER_STATE_CONCLUDED, refundStart, refundEnd }
    })
    const refundedUnits = Array.from({ length: 12 }, () => 0)
    for (const refund of refunds) {
      const value = refund.confirmedAt
      const date = new Date(typeof value === 'string' && !value.includes('T') ? value.replace(' ', 'T').replace(/ ?([+-]\d\d):?(\d\d)$/, '$1:$2') : value as string | number | Date)
      const ms = date.getTime()
      if (Number.isNaN(ms) || ms < starts[0] || ms >= starts[12]) continue
      let month = 1
      while (ms >= starts[month]) month++
      refundedUnits[month - 1] += Number(refund.units ?? 0)
    }
    const money = (value: bigint): number => Number(value) / 100

    return {
      productId,
      year,
      timezone,
      isPartial: Date.now() < starts[12],
      months: Array.from({ length: 12 }, (_, index) => {
        const totals = sold.get(index + 1) ?? { units: 0, grossMinor: 0n, netMinor: 0n }
        return {
          month: index + 1,
          unitsSold: totals.units,
          grossRevenue: money(totals.grossMinor),
          discountedRevenue: money(totals.grossMinor - totals.netMinor),
          soldRevenue: money(totals.netMinor),
          refundedUnits: refundedUnits[index]
        }
      })
    }
  }

  async getTopProducts(
    filter: DashboardFilter
  ): Promise<TopProductSale[]> {
    const sequelize = this.getSequelize()

    const categoryClause = filter.categoryIds?.length
      ? 'AND "catId" IN (:categoryIds)'
      : ''

    const orderByColumn =
      filter.sortBy === 'revenue'
        ? 'revenue'
        : 'unitsSold'

    const scope = await this.periodScope(filter.startAt, filter.endAt)
    // Per partition: product and extra revenue grouped by parent product, each receiving its
    // proportional share of the order discount (an order and its lines share a partition).
    const sold = await perPartitionSql(this.port(), scope.keys, p => `
      WITH orders_in_range AS (${SequelizeDashboardCommercialRepository.ordersInRangeSql(p)}),
      product_components AS (
        SELECT
          o."orderId",
          l."lineId" AS "idProduct",
          COALESCE(l."name", pr."pName", 'Producto') AS "productName",
          pr."ProImage" AS "image",
          COALESCE(l."quantity", 1) AS "units",
          COALESCE(l."unitPrice", 0) * COALESCE(l."quantity", 1) AS "grossRevenue",
          COALESCE(l."categoryId", pr."carProId") AS "catId"
        FROM orders_in_range o
        INNER JOIN ${p.line} l ON l."saleNo" = o."orderId"
        LEFT JOIN ${this.table(PRODUCT_MODEL)} pr ON pr."pId" = l."lineId"
        UNION ALL
        SELECT
          o."orderId",
          l."lineId" AS "idProduct",
          COALESCE(l."name", 'Producto') AS "productName",
          NULL AS "image",
          0 AS "units",
          COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1) AS "grossRevenue",
          l."categoryId" AS "catId"
        FROM orders_in_range o
        INNER JOIN ${p.line} l ON l."saleNo" = o."orderId"
        INNER JOIN ${p.extra} e ON e."lineNo" = l."lineNo"
      ),
      -- Components of the same parent product inside each order.
      product_by_order AS (
        SELECT "orderId", MIN("idProduct") AS "idProduct", "productName", MAX("image") AS "image", "catId",
          SUM("units") AS "units", SUM("grossRevenue") AS "grossRevenue"
        FROM product_components
        GROUP BY "orderId", "productName", "catId"
      ),
      -- Gross order total from ALL products, extras included.
      order_component_totals AS (
        SELECT "orderId", SUM("grossRevenue") AS "grossTotal" FROM product_by_order GROUP BY "orderId"
      )
      SELECT
        MIN(pb."idProduct") AS "idProduct",
        pb."productName",
        MAX(pb."image") AS "image",
        pb."catId",
        COALESCE(SUM(pb."units"), 0) AS "unitsSold",
        COALESCE(SUM(pb."grossRevenue" * ${SequelizeDashboardCommercialRepository.NET_RATIO_SQL}), 0) AS "revenue"
      FROM product_by_order pb
      INNER JOIN orders_in_range o ON o."orderId" = pb."orderId"
      INNER JOIN order_component_totals ot ON ot."orderId" = pb."orderId"
      GROUP BY pb."productName", pb."catId"
      HAVING SUM(pb."grossRevenue") > 0 OR SUM(pb."units") > 0`,
    'SELECT NULL AS "idProduct", NULL AS "productName", NULL AS "image", NULL AS "catId", 0 AS "unitsSold", 0 AS "revenue" WHERE 1 = 0')

    const rows = await sequelize.query<{
      idProduct: string | null
      productName: string | null
      image: string | null
      unitsSold: number | string | null
      revenue: number | string | null
    }>(
      `
      WITH sold_products AS (${sold}),
      refunded_lines AS (${await this.refundedLinesSql(filter)}),
      -- Net per product: units and revenue of the period minus lines refunded in the period.
      ranked_products AS (
        SELECT
          MIN("idProduct") AS "idProduct",
          "productName",
          MAX("image") AS "image",
          "catId",
          COALESCE(SUM("unitsSold"), 0) AS "unitsSold",
          COALESCE(SUM("revenue"), 0) AS "revenue"
        FROM (
          SELECT "idProduct", "productName", "image", "catId", "unitsSold", "revenue" FROM sold_products
          UNION ALL
          SELECT "idProduct", "productName", "image", "catId", "units" AS "unitsSold", "revenue" FROM refunded_lines
        ) net
        GROUP BY "productName", "catId"
      )

      SELECT
        "idProduct",
        "productName",
        "image",
        "unitsSold",
        "revenue"
      FROM ranked_products
      WHERE 1 = 1
        ${categoryClause}
      ORDER BY "${orderByColumn}" DESC
      LIMIT :limit;
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          concluded: ORDER_STATE_CONCLUDED,
          concludedIds: scope.concludedIds,
          fromMs: scope.fromMs,
          toMs: scope.toMs,
          categoryIds: filter.categoryIds ?? [],
          ...SequelizeDashboardCommercialRepository.refundBounds(filter),
          limit: Math.min(
            filter.pageSize ?? TOP_PRODUCTS_LIMIT,
            TOP_PRODUCTS_LIMIT
          )
        }
      }
    )

    return rows.map((row) => ({
      idProduct: row.idProduct ?? null,
      productName: row.productName ?? 'Producto sin nombre',
      image: row.image ?? null,
      unitsSold: Number(row.unitsSold ?? 0),
      revenue: roundMoney(Number(row.revenue ?? 0))
    }))
  }

  /**
   * Recent orders.
   *
   * total = gross sale value.
   * discountAmount = actual money discounted.
   * netTotal = final sale value.
   *
   * Legacy orders without netTotal reconstruct the net value
   * from grossTotal - discountAmount.
   */
  async getRecentOrders(
    filter: DashboardFilter
  ): Promise<RecentOrdersPage> {

    const page = filter.page ?? 1
    const pageSize = filter.pageSize ?? 10
    const offset = (page - 1) * pageSize

    const sortColumn =
      RECENT_ORDERS_SORT_ALLOWLIST[
        filter.sortBy ?? 'createdAt'
      ] ?? 'createdAt'

    const direction =
      filter.sortDirection === 'ASC'
        ? 'ASC'
        : 'DESC'

    const search = filter.search
      ? `%${filter.search.toLowerCase()}%`
      : null

    const searchClause = search
      ? 'AND LOWER(i."pCodeRef") LIKE :search'
      : ''

    const scope = await this.periodScope(filter.startAt, filter.endAt)
    const port = this.port()
    const params = {
      concludedIds: scope.concludedIds,
      fromMs: scope.fromMs,
      toMs: scope.toMs,
      ...(search ? { search } : {})
    }
    // Count and page come from sale_index (status + period index); only the page's sales are read
    // from their partitions. Through the projection every sale of the period computed its gross
    // with correlated subqueries before sorting (5 s for a year of 400 k sales).
    // Without a search the total comes from the per-status rollup (counts of sale_index by idStatus);
    // counting every concluded sale of a long range on sale_index took ~1 s at 416k sales.
    const rolled = !search && scope.concludedIds.length ? await rollupStatusCounts(port, { fromMs: scope.fromMs, toMs: scope.toMs }) : null
    const total = rolled
      ? scope.concludedIds.reduce((sum, id) => sum + (rolled.get(id) ?? 0), 0)
      : scope.concludedIds.length
        ? Number((await port.query(
          `SELECT COUNT(*) AS "total" FROM ${this.table('sale_index')} i
            WHERE i."idStatus" IN (:concludedIds) AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs ${searchClause}`,
          params
        ) as Array<{ total: number | string | null }>)[0]?.total ?? 0)
        : 0

    const byTotal = sortColumn !== 'createdAt'
    // By date: one arm per quarter and concluded status that walks the (idStatus, partitionKey, createdAtMs,
    // saleNo) index backwards or forwards and stops after offset + pageSize rows. Several statuses in one
    // IN, or a tie-break outside the index, made SQLite sort every sale of the range. Ties at the same
    // millisecond follow saleNo (insertion order) inside a quarter, then the quarter.
    const statusParams = Object.fromEntries(scope.concludedIds.map((id, n) => [`status${n}`, id]))
    const take = offset + pageSize
    const candidates = await perPartitionSql(port, scope.keys, p => byTotal
      ? `
      SELECT i."saleId" AS "saleId", i."saleNo" AS "saleNo", '${p.key}' AS "partitionKey", s."${sortColumn}" AS "sortValue"
      FROM ${p.index} i
      INNER JOIN ${p.sale} s ON s."saleNo" = i."saleNo"
      WHERE i."idStatus" IN (:concludedIds) AND i."partitionKey" = '${p.key}'
        AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs ${searchClause}
      ORDER BY "sortValue" ${direction}, i."saleId" ${direction}
      LIMIT ${take}`
      : scope.concludedIds.map((_, n) => `SELECT "saleId", "saleNo", "partitionKey", "sortValue" FROM (
        SELECT i."saleId" AS "saleId", i."saleNo" AS "saleNo", '${p.key}' AS "partitionKey", i."createdAtMs" AS "sortValue"
        FROM ${p.index} i
        WHERE i."idStatus" = :status${n} AND i."partitionKey" = '${p.key}'
          AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs ${searchClause}
        ORDER BY i."createdAtMs" ${direction}, i."saleNo" ${direction}
        LIMIT ${take}) a${n}`).join(' UNION ALL '),
    'SELECT NULL AS "saleId", NULL AS "saleNo", NULL AS "partitionKey", NULL AS "sortValue" WHERE 1 = 0')
    const tieBreak = byTotal ? `"saleId" ${direction}` : `"partitionKey" ${direction}, "saleNo" ${direction}`
    const pageRows = scope.keys.length && scope.concludedIds.length
      ? await port.query(
        `SELECT "saleId", "saleNo", "partitionKey" FROM (${candidates}) c ORDER BY "sortValue" ${direction}, ${tieBreak} LIMIT :limit OFFSET :offset`,
        { ...params, ...statusParams, limit: pageSize, offset }
      ) as Array<{ saleId: string, saleNo: number | string, partitionKey: string }>
      : []

    const saleNos = new Map<string, number[]>()
    for (const row of pageRows) {
      const list = saleNos.get(row.partitionKey) ?? []
      list.push(Number(row.saleNo))
      saleNos.set(row.partitionKey, list)
    }
    const details = await perPartitionSql(port, [...saleNos.keys()], p => `
      SELECT
        s."saleId" AS "orderId",
        s."pCodeRef" AS "code",
        ${saleTimestampSql('s."createdAtMs"')} AS "createdAt",
        ${ORDER_STATE_CONCLUDED} AS "statusState",
        -- Gross sale value, including products and extras.
        COALESCE(
          NULLIF(s."totalProductsPrice", 0),
          COALESCE((SELECT SUM(COALESCE(lT."unitPrice", 0) * COALESCE(lT."quantity", 1))
            FROM ${p.line} lT WHERE lT."saleNo" = s."saleNo"), 0)
          + COALESCE((SELECT SUM(COALESCE(eT."unitPrice", 0) * COALESCE(eT."quantity", 1))
            FROM ${p.extra} eT INNER JOIN ${p.line} lE ON lE."lineNo" = eT."lineNo" WHERE lE."saleNo" = s."saleNo"), 0),
          0
        ) AS "grossTotal",
        s."discountType" AS "discountType",
        s."discountAmount" AS "discountAmount",
        s."netTotal" AS "storedNet",
        (SELECT COALESCE(l2."name", p2."pName") FROM ${p.line} l2
          LEFT JOIN ${this.table(PRODUCT_MODEL)} p2 ON p2."pId" = l2."lineId"
          WHERE l2."saleNo" = s."saleNo" ORDER BY l2."lineNo" LIMIT 1) AS "productName",
        (SELECT COUNT(*) FROM ${p.line} l3 WHERE l3."saleNo" = s."saleNo") AS "itemCount"
      FROM ${p.sale} s
      WHERE s."saleNo" IN (${(saleNos.get(p.key) ?? []).filter(Number.isSafeInteger).join(', ') || 'NULL'})`, '')
    const detailRows = details
      ? await port.query(`
        SELECT d."orderId", d."code", d."createdAt", d."statusState", d."discountType", d."productName", d."itemCount",
          d."grossTotal" AS "total", COALESCE(d."discountAmount", 0) AS "discountAmount",
          -- Prefer persisted netTotal. Legacy fallback: grossTotal minus discountAmount.
          CASE
            WHEN d."storedNet" IS NOT NULL THEN CASE WHEN d."storedNet" < 0 THEN 0 ELSE d."storedNet" END
            ELSE CASE
              WHEN (d."grossTotal" - MAX(COALESCE(d."discountAmount", 0), 0)) > 0
                THEN d."grossTotal" - MAX(COALESCE(d."discountAmount", 0), 0)
              ELSE 0
            END
          END AS "netTotal"
        FROM (${details}) d`) as Array<{
        orderId: string
        code: string
        createdAt: string | Date
        statusState: number | string | null
        total: number | string | null
        discountType: string | null
        discountAmount: number | string | null
        netTotal: number | string | null
        productName: string | null
        itemCount: number | string | null
      }>
      : []
    const detailById = new Map(detailRows.map(row => [row.orderId, row]))
    const rows = pageRows.flatMap(row => detailById.get(row.saleId) ?? [])

    const mapped: RecentOrderRow[] = rows.map((row) => {
      const itemCount = Number(row.itemCount ?? 0)

      const extraItems = itemCount > 1
        ? itemCount - 1
        : 0

      const discountAmount = roundMoney(
        Number(row.discountAmount ?? 0)
      )

      return {
        orderId: row.orderId,
        code: row.code,
        productSummary: row.productName ?? 'Pedido',
        extraItems,
        createdAt: normalizeToIso(row.createdAt),
        statusState: Number(row.statusState ?? 0),

        // Gross sale value before discount.
        total: roundMoney(Number(row.total ?? 0)),

        discountType: row.discountType ?? null,
        discountAmount,

        // Final revenue after discount.
        netTotal: roundMoney(
          Number(row.netTotal ?? row.total ?? 0)
        )
      }
    })

    return {
      rows: mapped,
      total,
      page,
      pageSize
    }
  }
}
