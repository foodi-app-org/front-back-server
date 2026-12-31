import { minor } from 'exact-cart-totals'
import { formatMinor } from '@modules/accounting/application/accounting-queries'
import { CLIENTS_TABLE } from '@modules/clients/infrastructure/db/sequelize/models/sequelize-table.model'
import { loadUnitCosts } from '@modules/inventory_valuation/application/unit-costs'
import { PAYMENT_METHOD_MODEL } from '@modules/payment_method/infrastructure/db/sequelize/models/sequelize-payment_method.model'
import { EXTRA_PRODUCT_MODEL } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import {
  effectiveLowStockMin,
  resolveStockStatus,
  type StockStatus
} from '@modules/products/domain/services/stock-status.service'
import { PRODUCT_MODEL } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { loadLowStockThreshold } from '@modules/products/infrastructure/low-stock-threshold.reader'
import { PurchaseReports } from '@modules/purchases/application/purchase-reports'
import { SequelizeSupplierPaymentRepository } from '@modules/purchases/infrastructure/repositories/sequelize-supplier-payment.repository'
import { GetSalesIndicatorsUseCase } from '@modules/sales/application/use-cases/get-sales-indicators.usecase'
import { type PeriodCorrection, periodCorrections } from '@modules/sales/infrastructure/queries/period-corrections'
import { ORIGINAL_MINOR_SQL, SequelizeSalesFactsRepository } from '@modules/sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { ORDER_STATUS_TYPE_MODEL } from '@modules/status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { LOT_ORIGIN_LABELS } from '@modules/stock/domain/inventory-lots'
import { InventoryLotReader } from '@modules/stock/infrastructure/lots/inventory-lot.reader'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { isTaxCode,TAX_CATALOG } from '@modules/taxes/domain/tax-catalog'
import { isMissingTaxSource, queryTaxReport, queryTaxReportUnclassified, TAX_REPORT_CONCLUDED_STATE, TAX_REPORT_TIMEZONE, taxReportRange } from '@modules/taxes/infrastructure/tax-report.query'
import { models } from '@shared/infrastructure/db'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import {
  getPeriodRange,
  toStoredUtcFormat
} from '@shared/utils/period-range.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { QueryTypes } from 'sequelize'

import {
 msOf, salePartitionKeys, salePartitionTables, saleTimestampSql, unionPerPartition
} from '../../../status_order/infrastructure/persistence/sale-history.views'
import { findReportDefinition } from '../../domain/catalog/report-catalog'
import {
  ReportFilterValues,
  ReportTable
} from '../../domain/types'
import { loadEntriesBySale, loadProfitAndLoss } from './profit-and-loss'
import {
  civilDaySql,
  combineSalesByProductRows,
  fixedUtcOffsetMinutes,
  groupSalesByCivilDay,
  minorToNumber,
  PL_PRODUCTION_TRANSFER_LABEL,
  PL_PRODUCTION_TRANSFER_NOTE,
  PL_REASON_NO_COST,
  productMarginRows,
  profitAndLossLabels,
  profitAndLossRows,
  reportSql,
  ReportSqlModels,
  SalesDayEventRow,
  toSalesByDayRow
} from './report-data.helpers'

/** Model/table names passed to the shared SQL builders. */
const TABLE_MODELS: Omit<ReportSqlModels, 'parts' | 'refundParts'> = {
  PRODUCT_MODEL,
  EXTRA_PRODUCT_MODEL,
  ORDER_STATUS_TYPE_MODEL,
  PAYMENT_METHOD_MODEL
}

/**
 * The data portion of a report produced by a query method: always carries
 * `rows`, optionally a `summary` and a `note`. The `build` method combines this
 * with the catalog-derived `reportId`, `name` and `columns`.
 */
type ReportTableData = Pick<ReportTable, 'rows'> & Partial<Pick<ReportTable, 'summary' | 'note'>>

/** Order state that marks a concluded/confirmed sale. */
const ORDER_STATE_CONCLUDED = 4
/**
 * Fecha y hora en la hora legal de Colombia (la del periodo fiscal del reporte), con el
 * mismo formato para ventas y devoluciones: 'AAAA-MM-DD HH:mm:ss'. NaN (fecha ilegible) → ''.
 */
const BOGOTA_FORMAT = zonedDateTime(TAX_REPORT_TIMEZONE)

export const bogotaDateTime = (ms: number): string => BOGOTA_FORMAT(ms)

/**
 * Formateador de fecha y hora en `timezone` (la del reporte: la misma que decide qué ventas entran en el periodo).
 * Se arma por partes: el binario empaquetado (Node sin ICU completo) ignora el orden de otros locales.
 */
export function zonedDateTime (timezone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

  return ms => {
    if (!Number.isFinite(ms)) return ''
    const part = Object.fromEntries(format.formatToParts(ms).map(p => [p.type, p.value]))

    return `${part.year}-${part.month}-${part.day} ${part.hour === '24' ? '00' : part.hour}:${part.minute}:${part.second}`
  }
}

/** Instante de un valor de fecha guardado: ISO, texto 'AAAA-MM-DD HH:mm:ss.SSS +00:00' (UTC) o Date. */
const instantOf = (value: string | Date): number =>
  value instanceof Date ? value.getTime() : new Date(String(value).trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z')).getTime()
/** Default low-stock threshold for the low-stock report. */
/** Etiquetas del estado de inventario (misma regla que listados y detalle). */
const STOCK_STATUS_LABEL: Record<StockStatus, string> = {
  AVAILABLE: 'Disponible',
  LOW_STOCK: 'Stock bajo',
  OUT_OF_STOCK: 'Agotado',
  OVERSTOCK: 'Sobre stock',
  UNMANAGED: 'Sin control'
}
/** Fuera del catálogo (desactivado o archivado) con unidades que nadie ha dado de baja. */
const INACTIVE_WITH_STOCK_LABEL = 'Inactivo con existencias'
/**
 * Active state shared by products (`pState`) and extras (`exState`).
 * StateProduct.ACTIVE === StateProductExtra.ACTIVE === 1. Used by CURRENT
 * inventory reports to exclude inactive/archived items (0 / -1). It is NOT
 * applied to historical sales reports (see salesByProduct).
 */
const STATE_ACTIVE = 1

/**
 * A resolved half-open UTC range expressed in the DB stored-text format so
 * lexicographic comparisons against text `createdAt` columns are correct on
 * both SQLite (dev) and PostgreSQL (prod).
 */
interface StoredRange {
  startAt: string
  endAt: string
}

/**
 * Report data service. Produces a uniform {@link ReportTable} per report id and
 * is fully decoupled from file generation (XLSX/CSV). Every query is scoped to
 * the tenant schema and respects the authoritative sale-total rules of the POS
 * (header `totalProductsPrice` with a `shopping_carts` fallback, concluded =
 * `order_status_types.state = 4`).
 */
export class ReportDataService {
  /**
   * Table names plus, for a period, the partitions of the light sale history (ADR-P10) holding its
   * sales (`parts`) and the sales refunded in it (`refundParts`). Without a period both are empty.
   */
  private async sqlModels (range?: StoredRange): Promise<ReportSqlModels> {
    if (!range) return { ...TABLE_MODELS, parts: [], refundParts: [] }
    const port = this.port()
    const { refundStart, refundEnd } = this.refundBounds(range)
    const [saleKeys, refundKeys] = await Promise.all([
      salePartitionKeys(port, { fromMs: Date.parse(refundStart), toMs: Date.parse(refundEnd) }),
      salePartitionKeys(port, { refundsFrom: refundStart, refundsTo: refundEnd })
    ])

    return { ...TABLE_MODELS, parts: await salePartitionTables(port, saleKeys), refundParts: await salePartitionTables(port, refundKeys) }
  }

  /** Query port over this tenant's tables, for the sale-history partition helpers. */
  private port () {
    return {
      query: async (sql: string, params?: Record<string, unknown>) =>
        await this.sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
      table: (name: string) => `"${this.tenant}.${name}"`
    }
  }

  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  /** "Umbral de stock bajo" de la tienda (Configuración > Inventario). */
  private async storeThreshold(): Promise<number> {
    return loadLowStockThreshold(removeTenantPrefix(this.tenant))
  }

  private get sequelize() {
    const sequelize = models.Product.sequelize

    if (!sequelize) throw new Error('Sequelize instance is not available')

    return sequelize
  }

  /**
   * Builds the DB-comparable half-open range `[startAt, endAt)` for a report
   * request from calendar dates in the business timezone.
   *
   * Convention: start is inclusive (00:00 of startDate), end is exclusive
   * (00:00 of the day after endDate). Documented here and relied upon by every
   * date-bounded query below.
   */
  private resolveRange(startDate: string, endDate: string, timezone: string): StoredRange {
    const range = getPeriodRange({ preset: 'custom', from: startDate, to: endDate, timezone })

    return {
      startAt: toStoredUtcFormat(range.startAt),
      endAt: toStoredUtcFormat(range.endAt)
    }
  }

  /**
   * Resolves a single report into a tabular result.
   *
   * @param reportId - Catalog report id.
   * @param startDate - Inclusive start calendar date (YYYY-MM-DD).
   * @param endDate - Inclusive end calendar date (YYYY-MM-DD).
   * @param timezone - Business timezone.
   * @param filters - Optional validated filter values for this report.
   * @returns A {@link ReportTable} ready for export.
   * @throws When the report id is unknown or not implemented.
   */
  async build(
    reportId: string,
    startDate: string,
    endDate: string,
    timezone: string,
    filters: ReportFilterValues = {}
  ): Promise<ReportTable> {
    const def = findReportDefinition(reportId)

    if (!def) throw new Error(`Unknown report: ${reportId}`)
    if (!def.enabled) {
      throw new Error(`Report not available: ${reportId}. ${def.disabledReason ?? ''}`.trim())
    }

    const range = this.resolveRange(startDate, endDate, timezone)
    const base = { reportId, name: def.name, columns: def.availableFields }

    switch (reportId) {
      case 'sales.summary':
        return { ...base, ...(await this.salesSummary(range)) }
      case 'sales.detail':
        return { ...base, ...(await this.salesDetail(range, timezone, filters)) }
      case 'sales.byDay':
        return { ...base, ...(await this.salesByDay(range, timezone)) }
      case 'sales.byPaymentMethod':
        return { ...base, ...(await this.salesByPaymentMethod(range)) }
      case 'sales.byProduct':
        return { ...base, ...(await this.salesByProduct(range)) }
      case 'sales.topProducts':
        return { ...base, ...(await this.salesByProduct(range, 25)) }
      case 'sales.cancelled':
        return { ...base, ...(await this.salesCancelled(range, timezone)) }
      case 'products.catalog':
        return { ...base, ...(await this.productsCatalog()) }
      case 'products.lowStock':
        return { ...base, ...(await this.productsLowStock()) }
      case 'inventory.current':
        return { ...base, ...(await this.inventoryCurrent()) }
      case 'inventory.movements':
        return { ...base, ...(await this.inventoryMovements(range, timezone, filters)) }
      case 'inventory.byOrigin':
        return { ...base, ...(await this.inventoryByOrigin(range)) }
      case 'clients.list':
        return { ...base, ...(await this.clientsList(range, timezone)) }
      case 'financial.taxes':
        return { ...base, ...(await this.taxesByRate(startDate, endDate)) }
      case 'financial.taxesDetail':
        return { ...base, ...(await this.taxesDetail(startDate, endDate, filters)) }
      case 'financial.profit':
        return { ...base, ...(await this.profitAndLoss(startDate, endDate)) }
      case 'purchases.list':
      case 'purchases.payablesAging':
      case 'purchases.vatDeductible':
      case 'purchases.notInvoiced':
        return { ...base, ...(await this.purchaseReport(reportId, startDate, endDate, filters)) }
      case 'financial.productMargin':
        return { ...base, ...(await this.productMargin(range)) }
      default:
        throw new Error(`Report not implemented: ${reportId}`)
    }
  }

  /** Build a single export selection in order, sharing the ranked product aggregates only within this job. */
  async *buildSelection(
    reportIds: readonly string[], startDate: string, endDate: string, timezone: string,
    filters: Record<string, ReportFilterValues> = {}
  ): AsyncGenerator<ReportTable> {
    const shareRanking = reportIds.includes('sales.byProduct') && reportIds.includes('sales.topProducts')
    let ranking: ReportTable | undefined

    for (const id of reportIds) {
      if (shareRanking && (id === 'sales.byProduct' || id === 'sales.topProducts')) {
        ranking ??= await this.build('sales.byProduct', startDate, endDate, timezone, filters['sales.byProduct'])
        if (id === 'sales.byProduct') yield ranking
        else {
          const definition = findReportDefinition(id)!

          yield { ...ranking, reportId: id, name: definition.name, columns: definition.availableFields, rows: ranking.rows.slice(0, 25) }
        }
      } else {
        yield await this.build(id, startDate, endDate, timezone, filters[id])
      }
    }
  }

  // ---------------------------------------------------------------- TAXES

  /**
   * TAX-2.7: días civiles en America/Bogota (hora legal de Colombia, ver TAX_REPORT_TIMEZONE). El
   * exporte que lo incluye se genera entero en esa zona (ReportRequestService), así byDay coincide.
   */
  private async taxesByRate(startDate: string, endDate: string): Promise<ReportTableData> {
    const report = await queryTaxReport(this.sequelize, this.tenant, removeTenantPrefix(this.tenant), startDate, endDate)
    // D-13 (RT-03-04): NO_GRAVADO sin clasificar aparte del no gravado legal; se omite solo si falta la columna (migración pendiente); otro error falla el reporte.
    const unclassified = await queryTaxReportUnclassified(this.sequelize, this.tenant, removeTenantPrefix(this.tenant), startDate, endDate)
      .catch((error: unknown) => { if (isMissingTaxSource(error)) return null; throw error })
    const purchases = new PurchaseReports(removeTenantPrefix(this.tenant))
    const purchaseRows = await purchases.ready() ? await purchases.vatDeductible(startDate, endDate) : []
    // Las filas de notas crédito y anulaciones traen el IVA descontable revertido en negativo: se suma con su signo
    // (minor() solo admite no negativos; antes, una nota crédito en el periodo tumbaba toda la exportación).
    const signedMinor = (value: unknown): bigint => { const text = String(value)

 return text.startsWith('-') ? -minor(text.slice(1), 'deductible') : minor(text, 'deductible') }
    const purchaseVat = purchaseRows.reduce((total, row) => total + signedMinor(row.deductible), 0n)

    return {
      rows: report.rows.map(r => ({ ...r })),
      summary: [
        { label: 'Base neta', value: report.totals.netBase },
        { label: 'Impuesto neto', value: report.totals.netTax },
        { label: 'IVA descontable de compras y gastos (neto de notas crédito y anulaciones)', value: Number(formatMinor(purchaseVat)) },
        ...report.totals.byFamily.map(f => ({ label: `Impuesto ${f.family}`, value: f.netTax })),
        ...(unclassified ? [{ label: `${unclassified.label} (NO_GRAVADO) — base`, value: unclassified.base }, { label: `${unclassified.label} — ventas`, value: unclassified.saleCount }] : [])
      ],
      note: 'Ventas y devoluciones con snapshot fiscal. El IVA descontable de compras y gastos se informa separado de los impuestos generados; este reporte no determina por sí solo el impuesto a pagar.'
    }
  }

  /**
   * R3.08 (RPT-10): drill-down of financial.taxes — each sale (and each refund)
   * of a rate with its base, tax and the journal entry that posted it. Same
   * population, filters and Bogotá civil days as taxReport.
   */
  private async taxesDetail(startDate: string, endDate: string, filters: ReportFilterValues): Promise<ReportTableData> {
    const idStore = removeTenantPrefix(this.tenant)
    const range = taxReportRange(startDate, endDate)
    const codes = this.asArray(filters.taxCode)
    const codeClause = codes.length ? 'AND @."taxCode" IN (:codes)' : ''
    const replacements = { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range, ...this.refundBounds(range), ...(codes.length ? { codes } : {}) }
    const [sales, refunds] = await Promise.all([
      this.sequelize.query<{ saleId: string, code: string | null, date: string | Date, taxCode: string, rate: number | string, base: number | string, tax: number | string }>(
        reportSql.taxDetailSales(this.tenant, (await this.sqlModels(range)), codeClause), { type: QueryTypes.SELECT, replacements }),
      this.sequelize.query<{ saleId: string, paymentId: string | null, code: string | null, date: string | Date, taxCode: string, rate: number | string, baseMinor: number | string, taxMinor: number | string }>(
        reportSql.taxDetailRefunds(this.tenant, (await this.sqlModels(range)), codeClause), { type: QueryTypes.SELECT, replacements })
    ])
    const entries = await loadEntriesBySale(idStore, [...sales, ...refunds].map(r => r.saleId))
    const numbers = (match: (e: { saleId: string, sourceType: string, sourceId: string }) => boolean) =>
      entries.filter(match).map(e => `#${e.number}`).join(', ')
    const label = (code: string) => (isTaxCode(code) ? TAX_CATALOG[code].label : code)
    const rows = [
      ...sales.map(r => ({
        at: new Date(r.date instanceof Date ? r.date : String(r.date).trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z')).getTime(),
        row: {
          kind: 'Venta', date: '', code: r.code ?? '', label: label(r.taxCode),
          rate: Number(r.rate), base: Number(r.base), tax: Number(r.tax), saleId: r.saleId,
          entries: numbers(e => e.saleId === r.saleId && e.sourceType === 'SALE_PAYMENT')
        }
      })),
      ...refunds.map(r => ({
        at: new Date(r.date).getTime(),
        row: {
          kind: 'Devolución', date: '', code: r.code ?? '', label: label(r.taxCode),
          rate: Number(r.rate), base: -minorToNumber(BigInt(String(r.baseMinor))), tax: -minorToNumber(BigInt(String(r.taxMinor))), saleId: r.saleId,
          entries: numbers(e => e.sourceType === 'REFUND_PAYMENT' && e.sourceId === r.paymentId)
        }
      }))
    ].sort((a, b) => a.at - b.at).map(r => ({ ...r.row, date: bogotaDateTime(r.at) }))

    return {
      rows,
      note: 'Detalle de "Impuestos por tarifa": ventas por fecha de creación y devoluciones por fecha de confirmación (hora legal de Colombia). "Asientos" = número del asiento en el libro diario.'
    }
  }

  /** R3.04 (ACC-4): P&G from the journal; the accounting date is the Colombian civil day. */
  /** F14: reportes de compras (facturas, CxP, IVA descontable, recepciones sin factura). */
  private async purchaseReport(reportId: string, startDate: string, endDate: string, filters: ReportFilterValues = {}): Promise<ReportTableData> {
    const storeId = removeTenantPrefix(this.tenant)
    const suppliers = this.asArray(filters.thirdPartyId)
    const reports = new PurchaseReports(storeId)

    if (!await reports.ready()) return { rows: [], note: 'El módulo de compras aún no está habilitado en este comercio.' }
    if (reportId === 'purchases.list') {
      const rows = await reports.purchasesList(startDate, endDate, suppliers)
      const posted = rows.filter(row => row.status !== 'Anulada')
      const sum = (key: string) => Math.round(posted.reduce((total, row) => total + Number(row[key]), 0) * 100) / 100

      return { rows, summary: [{ label: 'Total compras', value: sum('total') }, { label: 'IVA descontable', value: sum('deductible') }, { label: 'Saldo por pagar', value: sum('balance') }] }
    }
    if (reportId === 'purchases.vatDeductible') {
      const rows = await reports.vatDeductible(startDate, endDate, suppliers)
      const deductible = Math.round(rows.reduce((total, row) => total + Number(row.deductible), 0) * 100) / 100

      return { rows, summary: [{ label: 'IVA descontable neto', value: deductible }], note: 'Facturas y gastos por fecha contable; las notas crédito y las anulaciones restan en la fecha en que se contabilizaron. La tarifa de los gastos se deduce de su base e impuesto. Validar con el contador antes de declarar.' }
    }
    if (reportId === 'purchases.notInvoiced') {
      const rows = await reports.receiptsNotInvoiced(suppliers)

      return { rows, summary: [{ label: 'Valor pendiente de factura', value: Math.round(rows.reduce((total, row) => total + Number(row.value), 0) * 100) / 100 }] }
    }
    const aging = await new SequelizeSupplierPaymentRepository(storeId).payables(endDate)

    return {
      rows: aging.filter(row => !suppliers.length || suppliers.includes(row.thirdPartyId)).map(row => ({
        supplier: row.supplierName ?? '', current: Number(row.current), days1to30: Number(row.days1to30), days31to60: Number(row.days31to60),
        days61to90: Number(row.days61to90), over90: Number(row.over90), openInvoices: Number(row.openInvoices), advances: Number(row.advances),
        reconciled: row.reconciled ? 'Sí' : `No (libro 2205: ${row.ledgerPayable})`
      })),
      note: `Saldos al ${endDate}.`
    }
  }

  /** F12: margen bruto por producto. Ingreso de las particiones de ventas; costo congelado de `sale_cost_lines`. */
  private async productMargin(range: StoredRange): Promise<ReportTableData> {
    const models = await this.sqlModels(range)
    const replacements = { concluded: ORDER_STATE_CONCLUDED, ...range, ...this.refundBounds(range) }

    type RevenueRow = { unitId: string | null, product: string | null, units: number | string | null, soldUnits: number | string | null, total: number | string | null }
    const [products, extras] = await Promise.all([
      this.sequelize.query<RevenueRow>(reportSql.marginRevenueBase(this.tenant, models), { type: QueryTypes.SELECT, replacements }),
      this.sequelize.query<RevenueRow>(reportSql.marginRevenueExtras(this.tenant, models), { type: QueryTypes.SELECT, replacements })
    ])
    const revenue = [
      ...products.map(row => ({ type: 'Producto' as const, row })),
      ...extras.map(row => ({ type: 'Complemento' as const, row }))
    // Con 0 unidades netas puede quedar ingreso (vendida y devuelta a precios distintos): la suma sigue siendo la del libro.
    ].filter(({ row }) => Number(row.units ?? 0) !== 0 || Number(row.total ?? 0) !== 0)
      .map(({ type, row }) => ({ type, unitId: String(row.unitId), product: String(row.product ?? ''), units: Number(row.units ?? 0), soldUnits: Number(row.soldUnits ?? 0), total: Math.round(Number(row.total ?? 0) * 100) / 100 }))
    const costs = await loadUnitCosts(removeTenantPrefix(this.tenant), new Date(range.startAt), new Date(range.endAt))
    const rows = productMarginRows(revenue, costs)
    const totalRevenue = Math.round(rows.reduce((sum, row) => sum + row.revenue, 0) * 100) / 100
    const totalMargin = rows.reduce((sum, row) => sum + (row.margin ?? 0), 0)
    const pending = rows.filter(row => row.cost === null).length

    return {
      rows,
      summary: [
        { label: 'Ingreso neto', value: totalRevenue },
        { label: 'Margen bruto (productos costeados)', value: Math.round(totalMargin * 100) / 100 },
        { label: 'Productos sin costo completo', value: pending }
      ],
      note: 'Costo = promedio ponderado congelado al vender; las devoluciones reingresan a ese costo. Productos sin apertura valorada no tienen margen. [VALIDAR CONTADOR]'
    }
  }

  private async profitAndLoss(startDate: string, endDate: string): Promise<ReportTableData> {
    const pl = await loadProfitAndLoss(removeTenantPrefix(this.tenant), startDate, endDate)

    return {
      rows: profitAndLossRows(pl),
      summary: [
        { label: profitAndLossLabels(pl.incompleteReasons.length === 0).net, value: minorToNumber(pl.netProfitMinor) },
        { label: 'Margen bruto', value: pl.grossMarginBasisPoints == null ? 'No disponible' : `${formatMinor(pl.grossMarginBasisPoints)} %` },
        // H10: el exporte lleva el mismo estado que la query profitAndLoss (incomplete / incompleteReasons).
        { label: 'Resultado incompleto', value: pl.incompleteReasons.length > 0 ? `Sí: ${pl.incompleteReasons.join('; ')}` : 'No' }
      ],
      note: (pl.incompleteReasons.length === 0
        ? 'Desde el libro diario. Impuestos (2408/2495) y propinas (2380) no son ingreso.'
        : pl.incompleteReasons.includes(PL_REASON_NO_COST)
          ? 'Desde el libro diario. Sin costo registrado: la utilidad no descuenta costo de ventas y el margen no está disponible. Impuestos (2408/2495) y propinas (2380) no son ingreso.'
          : 'Desde el libro diario. Costo de ventas parcial: hay unidades vendidas sin costo, la utilidad no descuenta todo el costo y el margen no está disponible. Impuestos (2408/2495) y propinas (2380) no son ingreso.') +
        ' Ingresos clasificados por concepto contable (ventas y domicilios = operacionales). ' +
        'Clasificación del domicilio como ingreso operacional pendiente de validación del contador.' +
        (pl.productionTransferMinor === 0n ? '' : ` ${PL_PRODUCTION_TRANSFER_LABEL}: ${PL_PRODUCTION_TRANSFER_NOTE}`)
    }
  }

  // ---------------------------------------------------------------- SALES

  private async salesSummary(range: StoredRange): Promise<ReportTableData> {
    const { parts } = await this.sqlModels(range)
    const rows = await this.sequelize.query<{
      orders: number | string
      total: number | string | null
      discount: number | string | null
      tip: number | string | null
    }>(
      `
      SELECT COALESCE(SUM("orders"), 0) AS "orders", COALESCE(SUM("total"), 0) AS "total", COALESCE(SUM("gross"), 0) AS "gross",
        COALESCE(SUM("discount"), 0) AS "discount", COALESCE(SUM("tip"), 0) AS "tip"
      FROM (${unionPerPartition(parts, p => `
      SELECT
        COUNT(*) AS "orders",
        -- Net income: discount-aware netTotal with a fallback to the gross
        -- totalProductsPrice for legacy rows (pre discount/net columns).
        COALESCE(SUM(
          CASE
            WHEN o."netTotal" IS NOT NULL AND o."netTotal" > 0 THEN o."netTotal"
            WHEN o."totalProductsPrice" IS NOT NULL AND o."totalProductsPrice" > 0 THEN o."totalProductsPrice"
            ELSE 0
          END
        ), 0) AS "total",
        -- Gross income (before global discount), for reference.
        COALESCE(SUM(
          CASE WHEN o."totalProductsPrice" IS NOT NULL AND o."totalProductsPrice" > 0
               THEN o."totalProductsPrice" ELSE 0 END
        ), 0) AS "gross",
        -- Prefer the real money discounted (discountAmount); fall back to the
        -- legacy discount column for rows that predate it.
        COALESCE(SUM(COALESCE(o."discountAmount", 0)), 0) AS "discount",
        COALESCE(SUM(o."tip"), 0) AS "tip"
      FROM ${p.index} i
      INNER JOIN "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" t ON t."idStatus" = i."idStatus"
      INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
      WHERE i."idStatus" IN (SELECT st."idStatus" FROM "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" st WHERE st."state" = :concluded)
        AND i."partitionKey" = '${p.key}'
        AND i."createdAtMs" >= ${msOf(':startAt')} AND i."createdAtMs" < ${msOf(':endAt')}`,
      'SELECT 0 AS "orders", 0 AS "total", 0 AS "gross", 0 AS "discount", 0 AS "tip" WHERE 1 = 0')}) s;
      `,
      { type: QueryTypes.SELECT, replacements: { concluded: ORDER_STATE_CONCLUDED, ...range } }
    )
    const r = rows[0] ?? { orders: 0, total: 0, gross: 0, discount: 0, tip: 0 }
    const listGross = Number((r as { gross?: number | string | null }).gross ?? 0)
    // Counts, net and ticket come from the sales-indicators engine (single source):
    // refunds and cancellations are subtracted the same way as in the dashboard.
    const toIso = (stored: string) => new Date(stored.trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z')).toISOString()
    const k = await new GetSalesIndicatorsUseCase(new SequelizeSalesFactsRepository(removeTenantPrefix(this.tenant)))
      .execute({ startAt: toIso(range.startAt), endAt: toIso(range.endAt) }, 'NOW')
    // The replaced versions of corrected sales leave the list price and the discounts too.
    const corrections = await periodCorrections(sequelizeSqlPort(removeTenantPrefix(this.tenant), null, this.sequelize), removeTenantPrefix(this.tenant), { startAt: toIso(range.startAt), endAt: toIso(range.endAt) })
    const replaced = (pick: (correction: PeriodCorrection) => bigint): bigint => corrections.reduce((total, correction) => total + pick(correction), 0n)
    const cop = (minor: bigint) => Number(minor) / 100
    const without = (amount: number, minor: bigint): string => String((Math.round(amount * 100) - Number(minor)) / 100)

    return {
      rows: [
        { metric: 'Ventas originales', value: String(k.grossSalesCount) },
        { metric: 'Ventas devueltas totalmente', value: String(k.fullyRefundedSalesCount) },
        { metric: 'Ventas efectivas', value: String(k.effectiveSalesCount) },
        { metric: 'Ingreso antes de descuentos', value: without(listGross, replaced(correction => correction.listMinor)) },
        { metric: 'Descuentos', value: without(Number(r.discount ?? 0), replaced(correction => correction.discountMinor)) },
        { metric: 'Ventas brutas', value: String(cop(k.grossSalesAmountMinor)) },
        { metric: 'Devoluciones del periodo', value: String(cop(k.refundAmountMinor)) },
        { metric: 'Ventas corregidas', value: String(k.correctedSalesCount) },
        { metric: 'Efecto de las correcciones (ya incluido)', value: String(cop(k.correctionsAmountMinor)) },
        { metric: 'Ventas netas', value: String(cop(k.netSalesAmountMinor)) },
        { metric: 'Ticket promedio', value: String(cop(k.averageTicketMinor)) },
        { metric: 'Propinas', value: String(Number(r.tip ?? 0)) }
      ],
      summary: [
        // Count: sales of the period still effective. Amount: period flow (refunds of earlier sales included).
        { label: 'Ventas efectivas', value: k.effectiveSalesCount },
        { label: 'Ventas netas del periodo', value: cop(k.netSalesAmountMinor) }
      ]
    }
  }

  private async salesDetail(range: StoredRange, timezone: string, filters: ReportFilterValues): Promise<ReportTableData> {
    const paymentFilter = this.asArray(filters.paymentMethod)
    const models = await this.sqlModels(range)
    const replacements = {
      concluded: ORDER_STATE_CONCLUDED,
      ...range,
      ...this.refundBounds(range),
      ...(paymentFilter.length ? { paymentIds: paymentFilter } : {})
    }
    const rows = await this.sequelize.query<{
      code: string
      date: string
      totalMinor: number | string | null
      discount: number | string | null
      tip: number | string | null
      paymentMethod: string | null
      channel: number | null
    }>(
      `
      SELECT * FROM (${unionPerPartition(models.parts, p => `
      SELECT
        o."pCodeRef" AS "code",
        ${saleTimestampSql('o."createdAtMs"')} AS "date",
        o."createdAtMs" AS "atMs",
        -- Same sale amount as "Ventas brutas" (sales-indicators ORIGINAL_MINOR_SQL).
        ${ORIGINAL_MINOR_SQL} AS "totalMinor",
        COALESCE(o."discountAmount", 0) AS "discount",
        COALESCE(o."tip", 0) AS "tip",
        ${reportSql.saleMethodLabel(this.tenant)} AS "paymentMethod",
        o."channel" AS "channel"
      FROM ${p.index} i
      INNER JOIN "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" t ON t."idStatus" = i."idStatus"
      INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
      LEFT JOIN "${this.tenant}.${PAYMENT_METHOD_MODEL}" pm ON o."payId" = pm."payId"
      WHERE i."idStatus" IN (SELECT st."idStatus" FROM "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" st WHERE st."state" = :concluded)
        AND i."partitionKey" = '${p.key}'
        AND i."createdAtMs" >= ${msOf(':startAt')} AND i."createdAtMs" < ${msOf(':endAt')}
        ${paymentFilter.length ? reportSql.saleMethodFilter(this.tenant) : ''}`, 'SELECT NULL AS "code", NULL AS "date", NULL AS "atMs", NULL AS "totalMinor", NULL AS "discount", NULL AS "tip", NULL AS "paymentMethod", NULL AS "channel" WHERE 1 = 0')}) d
      ORDER BY "atMs" ASC;
      `,
      { type: QueryTypes.SELECT, replacements }
    )
    // R3.06 (RPT-3/RPT-7): refunds confirmed in the period are negative rows on
    // their confirmation date, whatever the sale date (same as "Ventas netas").
    const refunds = await this.sequelize.query<{
      code: string
      date: string | Date
      refundMinor: number | string
      correction: number | string
      paymentMethod: string | null
      channel: number | null
    }>(reportSql.salesDetailRefunds(this.tenant, models, paymentFilter.length > 0), { type: QueryTypes.SELECT, replacements })
    const localDate = zonedDateTime(timezone)
    const channel = (value: number | null) => (value === 1 ? 'Cliente' : 'Tienda')

    return {
      rows: [
        ...rows.map((r) => ({
          at: instantOf(r.date),
          row: {
            kind: 'Venta',
            code: r.code,
            date: '',
            total: minorToNumber(BigInt(String(r.totalMinor ?? 0))),
            discount: Number(r.discount ?? 0),
            tip: Number(r.tip ?? 0),
            paymentMethod: r.paymentMethod ?? 'Sin registrar',
            channel: channel(r.channel)
          }
        })),
        ...refunds.map((r) => ({
          at: instantOf(r.date),
          row: {
            kind: Number(r.correction) === 1 ? 'Versión corregida' : 'Devolución',
            code: r.code,
            date: '',
            total: -minorToNumber(BigInt(String(r.refundMinor))),
            discount: 0,
            tip: 0,
            paymentMethod: r.paymentMethod ?? 'Sin registrar',
            channel: channel(r.channel)
          }
        }))
      ].sort((a, b) => a.at - b.at).map(r => ({ ...r.row, date: localDate(r.at) })),
      note: 'Las devoluciones, y las ventas reemplazadas por su versión corregida, aparecen como filas negativas en su fecha de confirmación; la suma del total es el neto del periodo.' + (paymentFilter.length ? ' Con el filtro de medio, una venta pagada con varios medios aparece por su total: lo que entró por cada uno está en «Ventas por método de pago».' : '')
    }
  }

  /**
   * R3.06 + R3.08 (RPT-9): sales by createdAt minus refunds by confirmedAt, per
   * civil day of the business timezone. Zones without DST (America/Bogota) are
   * grouped in SQL with their fixed offset; zones with DST fall back to grouping
   * the events in code, because one fixed offset would misplace the hours
   * around each transition.
   */
  private async salesByDay(range: StoredRange, timezone: string): Promise<ReportTableData> {
    const bounds = this.refundBounds(range)
    const replacements = { concluded: ORDER_STATE_CONCLUDED, ...range, ...bounds }
    const offset = fixedUtcOffsetMinutes(timezone, bounds.refundStart, bounds.refundEnd)
    const note = `Agrupado por día (zona horaria ${timezone}). Devoluciones restadas en su fecha de confirmación. Una venta corregida cuenta una vez, con su valor final.`

    if (offset == null) {
      const events = await this.sequelize.query<SalesDayEventRow>(
        reportSql.salesByDay(this.tenant, (await this.sqlModels(range)), ORIGINAL_MINOR_SQL),
        { type: QueryTypes.SELECT, replacements }
      )

      return { rows: groupSalesByCivilDay(events, timezone), note }
    }

    const dialect = this.sequelize.getDialect()
    const days = await this.sequelize.query<SalesDayEventRow & { at: string }>(
      reportSql.salesByDay(this.tenant, (await this.sqlModels(range)), ORIGINAL_MINOR_SQL, column => civilDaySql(column, dialect, offset)),
      { type: QueryTypes.SELECT, replacements }
    )
    const minor = (value: number | string | null) => BigInt(String(value ?? 0).split('.')[0] || '0')

    return {
      rows: days.map(d => toSalesByDayRow(String(d.at), minor(d.orders), minor(d.saleMinor), minor(d.refundMinor))),
      note
    }
  }

  /** R3.07 (RPT-8): applied money per payment method (concluded sales, net of REFUND) + cash rounding. */
  private async salesByPaymentMethod(range: StoredRange): Promise<ReportTableData> {
    const rows = await this.sequelize.query<{
      paymentMethod: string | null
      orders: number | string
      collectedMinor: number | string | null
      refundedMinor: number | string | null
      roundingMinor: number | string | null
    }>(reportSql.salesByPaymentMethod(this.tenant, (await this.sqlModels(range)), ORIGINAL_MINOR_SQL), {
      type: QueryTypes.SELECT,
      replacements: { concluded: ORDER_STATE_CONCLUDED, ...range, ...this.refundBounds(range) }
    })
    const minor = (value: number | string | null) => BigInt(String(value ?? 0).split('.')[0] || '0')

    return {
      rows: rows
        .map((r) => ({
          paymentMethod: r.paymentMethod ?? 'Sin registrar',
          orders: Number(r.orders ?? 0),
          collected: minorToNumber(minor(r.collectedMinor)),
          refunds: minorToNumber(minor(r.refundedMinor)),
          total: minorToNumber(minor(r.collectedMinor) - minor(r.refundedMinor)),
          cashRounding: minorToNumber(minor(r.roundingMinor))
        }))
        .sort((a, b) => b.total - a.total),
      note: 'Pagos confirmados de ventas concluidas por su fecha de confirmación (un pago mixto suma en cada medio); ' +
        'ventas sin pagos registrados (históricas) por su medio y fecha de venta. Montos aplicados a la venta; ' +
        'total = cobrado − devuelto. Redondeo efectivo = recibido físicamente − aplicado.'
    }
  }

  /** sale_refunds.confirmedAt is ISO-8601 text: refund bounds in that format. */
  private refundBounds (range: StoredRange): { refundStart: string; refundEnd: string } {
    const iso = (stored: string) => new Date(stored.trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z')).toISOString()

    return { refundStart: iso(range.startAt), refundEnd: iso(range.endAt) }
  }

  private async salesByProduct(range: StoredRange, limit?: number): Promise<ReportTableData> {
    // HISTORICAL-sales semantics: this report reflects what was actually sold in
    // the period. It must NOT be filtered by the CURRENT catalog active state,
    // because a product/extra sold while active and later deactivated is still a
    // valid historical sale. The queries join the SOLD snapshots
    // (`product_models_sold`, `products_extras_sold`) — not the live catalog —
    // so no current-state filter is applied here by design.
    //
    // Net amounts: each line's net (after discounts, tax included) is split between the product and its extras,
    // minus the period's refunds, so all the rows add up to "Ventas netas".
    const sqlModels = await this.sqlModels(range)
    const productRows = await this.sequelize.query<{ product: string | null; units: number | string | null; total: number | string | null }>(
      reportSql.salesByProductBase(this.tenant, sqlModels),
      {
        type: QueryTypes.SELECT,
        replacements: { concluded: ORDER_STATE_CONCLUDED, ...range, ...this.refundBounds(range) }
      }
    )
    // Extras sold, as independent rows with the name of the product they were sold with.
    const extraRows = await this.sequelize.query<{
      product: string | null
      parent: string | null
      units: number | string | null
      total: number | string | null
    }>(
      reportSql.salesByProductExtras(this.tenant, sqlModels),
      {
        type: QueryTypes.SELECT,
        replacements: { concluded: ORDER_STATE_CONCLUDED, ...range, ...this.refundBounds(range) }
      }
    )
    const rows = combineSalesByProductRows(productRows, extraRows, limit)

    return {
      rows,
      note:
        'Ingreso neto: después de descuentos y devoluciones del periodo, con el impuesto incluido. Los complementos se listan como líneas independientes (Tipo = Complemento) y su ingreso no está en la fila del producto principal: la suma de todas las filas es la venta neta.'
    }
  }

  private async salesCancelled(range: StoredRange, timezone: string): Promise<ReportTableData> {
    const rows = await this.sequelize.query<{ code: string; date: string; status: number | string | null; total: number | string | null }>(
      `
      SELECT * FROM (${unionPerPartition((await this.sqlModels(range)).parts, p => `
      SELECT
        o."pCodeRef" AS "code",
        ${saleTimestampSql('o."createdAtMs"')} AS "date",
        o."createdAtMs" AS "atMs",
        t."state" AS "status",
        COALESCE(o."totalProductsPrice", 0) AS "total"
      FROM ${p.index} i
      INNER JOIN "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" t ON t."idStatus" = i."idStatus"
      INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
      WHERE i."idStatus" IN (SELECT st."idStatus" FROM "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" st WHERE st."state" <> :concluded)
        AND i."partitionKey" = '${p.key}'
        AND i."createdAtMs" >= ${msOf(':startAt')} AND i."createdAtMs" < ${msOf(':endAt')}`,
      'SELECT NULL AS "code", NULL AS "date", NULL AS "atMs", NULL AS "status", NULL AS "total" WHERE 1 = 0')}) c
      ORDER BY "atMs" ASC;
      `,
      { type: QueryTypes.SELECT, replacements: { concluded: ORDER_STATE_CONCLUDED, ...range } }
    )
    const paid = await this.paidCancellations(range)
    const localDate = zonedDateTime(timezone)

    return {
      rows: [
        ...rows.map(r => ({ code: r.code, at: instantOf(r.date), status: `Estado ${Number(r.status ?? 0)}`, total: Number(r.total ?? 0) })),
        ...paid.map(r => ({ code: r.code, at: instantOf(r.date), status: 'Cancelada con devolución', total: Number(r.total ?? 0) }))
      ].sort((a, b) => a.at - b.at).map(({ at, ...row }) => ({ ...row, date: localDate(at) })),
      note: 'Pedidos no confirmados (estado distinto de concluido) por su fecha de creación: no cuentan como ventas. ' +
        '"Cancelada con devolución" = venta cobrada que se canceló, en la fecha en que se confirmó la devolución: sigue en las ventas y se resta como devolución.'
    }
  }

  /** Ventas cobradas canceladas en el periodo; sin la tabla de cancelaciones (migración pendiente) no hay ninguna. */
  private async paidCancellations(range: StoredRange): Promise<Array<{ code: string; date: string | Date; total: number | string | null }>> {
    if (!await tableHasColumns(sequelizeStockHistoryProbe(this.sequelize, this.tenant), 'sale_cancellation_operations', ['refundId', 'kind'])) return []

    return await this.sequelize.query(reportSql.salesCancelledPaid(this.tenant, await this.sqlModels(range)), {
      type: QueryTypes.SELECT,
      replacements: { concluded: ORDER_STATE_CONCLUDED, ...this.refundBounds(range) }
    })
  }

  // ------------------------------------------------------------- PRODUCTS

  private async productsCatalog(): Promise<ReportTableData> {
    const threshold = await this.storeThreshold()
    const rows = await this.sequelize.query<{
      code: string | null
      name: string | null
      price: number | string | null
      vat: number | string | null
      stock: number | string | null
      manageStock: boolean | number | null
      pState: number | string | null
      minStock: number | string | null
      maxStock: number | string | null
    }>(
      reportSql.catalogProducts(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT }
    )
    // All complementos (extras), regardless of manageStock, appear in the
    // catalog as independent items. Extras have no VAT in the model (vat = 0)
    // and their active flag is derived from exState = 1.
    const extras = await this.sequelize.query<{
      code: string | null
      name: string | null
      price: number | string | null
      stock: number | string | null
      manageStock: boolean | number | null
      exState: number | string | null
    }>(
      reportSql.catalogExtras(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT }
    )

    return {
      rows: [
        ...rows.map((r) => ({
          type: 'Producto',
          code: r.code ?? '',
          name: r.name ?? '',
          price: Number(r.price ?? 0),
          vat: Number(r.vat ?? 0),
          stock: Number(r.stock ?? 0),
          manageStock: Boolean(r.manageStock),
          status: STOCK_STATUS_LABEL[resolveStockStatus({ manageStock: Boolean(r.manageStock), stock: r.stock, minStock: r.minStock, maxStock: r.maxStock }, threshold)],
          active: Number(r.pState ?? 0) === 1
        })),
        ...extras.map((r) => ({
          type: 'Complemento',
          code: r.code ?? '',
          name: r.name ?? '',
          price: Number(r.price ?? 0),
          vat: 0,
          stock: Number(r.stock ?? 0),
          manageStock: Boolean(r.manageStock),
          status: STOCK_STATUS_LABEL[resolveStockStatus({ manageStock: Boolean(r.manageStock), stock: r.stock }, threshold)],
          active: Number(r.exState ?? 0) === 1
        }))
      ]
    }
  }

  private async productsLowStock(): Promise<ReportTableData> {
    const threshold = await this.storeThreshold()
    const rows = await this.sequelize.query<{
      code: string | null; name: string | null; stock: number | string | null
      minStock: number | string | null; maxStock: number | string | null
    }>(
      reportSql.lowStockProducts(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT, replacements: { threshold, active: STATE_ACTIVE } }
    )
    // Only ACTIVE complementos that manage stock can be "low stock"; extras with
    // manageStock=false are not inventory-controlled, and inactive/archived
    // extras are not current inventory, so neither must appear here.
    const extras = await this.sequelize.query<{ code: string | null; name: string | null; stock: number | string | null }>(
      reportSql.lowStockExtras(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT, replacements: { threshold, active: STATE_ACTIVE } }
    )

    return {
      rows: [
        ...rows.map((r) => ({
          type: 'Producto',
          code: r.code ?? '',
          name: r.name ?? '',
          stock: Number(r.stock ?? 0),
          minimum: effectiveLowStockMin(r.minStock, threshold),
          status: STOCK_STATUS_LABEL[resolveStockStatus({ manageStock: true, stock: r.stock, minStock: r.minStock, maxStock: r.maxStock }, threshold)]
        })),
        ...extras.map((r) => ({
          type: 'Complemento',
          code: r.code ?? '',
          name: r.name ?? '',
          stock: Number(r.stock ?? 0),
          minimum: threshold,
          status: STOCK_STATUS_LABEL[resolveStockStatus({ manageStock: true, stock: r.stock }, threshold)]
        }))
      ],
      note: `Umbral de stock bajo de la tienda: ${threshold} unidades (Configuración › Inventario). Los productos con mínimo propio usan ese mínimo. Incluye complementos que gestionan inventario.`
    }
  }

  // ------------------------------------------------------------ INVENTORY

  private async inventoryCurrent(): Promise<ReportTableData> {
    const threshold = await this.storeThreshold()
    // Products managing stock. CURRENT-inventory semantics: only ACTIVE
    // products (pState = 1) that manage stock count as available inventory.
    // Inactive/archived products that still hold stock are listed apart (see `inactiveRows`).
    const products = await this.sequelize.query<{
      code: string | null
      name: string | null
      stock: number | string | null
      price: number | string | null
      minStock?: number | string | null
      maxStock?: number | string | null
    }>(
      reportSql.inventoryCurrentProducts(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT, replacements: { active: STATE_ACTIVE } }
    )
    // Complementos (extras) that manage their own inventory. Extras have no
    // `pCode`; the exPid is used as the identifying code. Only ACTIVE
    // (exState = 1) extras with manageStock=true are real current inventory
    // (manageStock=false are NOT stock-controlled; inactive are not available).
    const extras = await this.sequelize.query<{
      code: string | null
      name: string | null
      stock: number | string | null
      price: number | string | null
    }>(
      reportSql.inventoryCurrentExtras(this.tenant, (await this.sqlModels())),
      { type: QueryTypes.SELECT, replacements: { active: STATE_ACTIVE } }
    )
    const toRow = (type: string) => (r: {
      code: string | null; name: string | null; stock: number | string | null; price: number | string | null
      minStock?: number | string | null; maxStock?: number | string | null
    }) => {
      const stock = Number(r.stock ?? 0)
      const price = Number(r.price ?? 0)

      return {
        type,
        code: r.code ?? '',
        name: r.name ?? '',
        stock,
        status: STOCK_STATUS_LABEL[resolveStockStatus({ manageStock: true, stock, minStock: r.minStock, maxStock: r.maxStock }, threshold)],
        price,
        value: Math.round(stock * price * 100) / 100
      }
    }

    // Fuera del catálogo con existencias: se listan aparte y sin valor estimado, porque no se pueden vender.
    type InactiveRow = { code: string | null; name: string | null; stock: number | string | null; price: number | string | null }
    const inactive = async (sql: string): Promise<InactiveRow[]> =>
      await this.sequelize.query<InactiveRow>(sql, { type: QueryTypes.SELECT, replacements: { active: STATE_ACTIVE } })
    const sqlModels = await this.sqlModels()
    const toInactiveRow = (type: string) => (r: InactiveRow) => ({
      type, code: r.code ?? '', name: r.name ?? '', stock: Number(r.stock ?? 0), status: INACTIVE_WITH_STOCK_LABEL, price: Number(r.price ?? 0), value: null
    })
    const inactiveRows = [
      ...(await inactive(reportSql.inventoryInactiveProducts(this.tenant, sqlModels))).map(toInactiveRow('Producto')),
      ...(await inactive(reportSql.inventoryInactiveExtras(this.tenant, sqlModels))).map(toInactiveRow('Complemento'))
    ]

    return {
      rows: [
        ...products.map(toRow('Producto')),
        ...extras.map(toRow('Complemento')),
        ...inactiveRows
      ],
      note: `Valor estimado = stock × precio de venta (no es costo de adquisición). Incluye complementos que gestionan inventario.${inactiveRows.length > 0 ? ` «${INACTIVE_WITH_STOCK_LABEL}»: está fuera del catálogo y no se vende, pero sigue siendo inventario del negocio hasta darlo de baja; va sin valor estimado.` : ''} Estado con umbral de stock bajo de ${threshold} unidades o el mínimo propio del producto.`
    }
  }

  private async inventoryMovements(range: StoredRange, timezone: string, filters: ReportFilterValues): Promise<ReportTableData> {
    const typeFilter = this.asArray(filters.movementType)
    const typeClause = typeFilter.length ? 'AND h."type" IN (:types)' : ''
    // F14 kardex valorado: las columnas de costo existen solo en comercios migrados (2.4).
    const valued = await tableHasColumns(sequelizeStockHistoryProbe(this.sequelize, this.tenant), 'stock_history', ['unitCostMinor', 'valueDeltaMinor'])
    // Join product and extra names so each movement is identifiable. Extras live
    // in the same stock_history table keyed by exPid.
    const rows = await this.sequelize.query<{
      date: string
      product: string | null
      type: string
      delta: number | string
      meta: string | null
      unitCostMinor?: number | string | null
      valueDeltaMinor?: number | string | null
    }>(
      `
      SELECT h."createdAt" AS "date",
             COALESCE(p."pName", e."extraName", h."pId") AS "product",
             h."type" AS "type",
             h."delta" AS "delta",
             h."meta" AS "meta"${valued ? ', h."unitCostMinor" AS "unitCostMinor", h."valueDeltaMinor" AS "valueDeltaMinor"' : ''}
      FROM "${this.tenant}.stock_history" h
      LEFT JOIN "${this.tenant}.${PRODUCT_MODEL}" p ON p."pId" = h."pId"
      LEFT JOIN "${this.tenant}.${EXTRA_PRODUCT_MODEL}" e ON e."exPid" = h."pId"
      WHERE h."createdAt" >= :startAt AND h."createdAt" < :endAt
        ${typeClause}
      ORDER BY h."createdAt" ASC;
      `,
      {
        type: QueryTypes.SELECT,
        replacements: { ...range, ...(typeFilter.length ? { types: typeFilter } : {}) }
      }
    )
    const localDate = zonedDateTime(timezone)
    const typeLabels: Record<string, string> = {
      RESTOCK: 'Entrada',
      DECREMENT: 'Salida por venta',
      ADJUST: 'Ajuste',
      RESERVE: 'Reserva',
      RELEASE: 'Liberación'
    }

    return {
      rows: rows.map((r) => {
        let reference = ''

        if (r.meta) {
          try {
            const meta = JSON.parse(r.meta) as Record<string, unknown>

            reference = String(meta.reference ?? meta.pCodeRef ?? meta.requested ?? '')
          } catch {
            reference = ''
          }
        }

        return {
          date: localDate(instantOf(r.date)),
          product: r.product ?? '',
          type: typeLabels[r.type] ?? r.type,
          delta: Number(r.delta ?? 0),
          unitCost: r.unitCostMinor == null ? null : minorToNumber(BigInt(String(r.unitCostMinor))),
          value: r.valueDeltaMinor == null ? null : minorToNumber(BigInt(String(r.valueDeltaMinor))),
          reference
        }
      }),
      note:
        'Movimientos reales del historial de inventario. El inventario histórico no se infiere desde el stock actual.'
    }
  }

  /** Misma lectura que «Existencias por origen» en pantalla. El permiso del informe (finance.read) habilita costo y proveedor. */
  private async inventoryByOrigin (range: StoredRange): Promise<ReportTableData> {
    const report = await new InventoryLotReader(removeTenantPrefix(this.tenant), true).report(instantOf(range.startAt), instantOf(range.endAt))

    return {
      rows: report.rows.map(row => ({
        origin: LOT_ORIGIN_LABELS[row.origin],
        supplier: row.supplierName ?? '',
        entered: row.entered,
        sold: row.sold,
        otherOut: row.otherOut,
        onHand: row.onHand,
        blocked: row.blocked,
        soldCost: row.soldCost === null ? null : Number(row.soldCost),
        soldWithoutCost: row.soldWithoutCost
      })),
      note: report.ready
        ? 'El costo es el que tuvo cada entrada. La contabilidad usa el costo promedio, por eso pueden diferir. Lo vendido sin costo registrado no se suma.'
        : 'Este comercio todavía no lleva las existencias por origen.'
    }
  }

  // -------------------------------------------------------------- CLIENTS

  private async clientsList(range: StoredRange, timezone: string): Promise<ReportTableData> {
    const rows = await this.sequelize.query<{
      clientName: string | null
      clientLastName: string | null
      ccClient: string | null
      clientNumber: string | null
      email: string | null
      createdAt: string
    }>(
      `
      SELECT "clientName", "clientLastName", "ccClient", "clientNumber", "email", "createdAt"
      FROM "${this.tenant}.${CLIENTS_TABLE}"
      WHERE "clState" <> -1
        AND "createdAt" >= :startAt AND "createdAt" < :endAt
      ORDER BY "createdAt" DESC;
      `,
      { type: QueryTypes.SELECT, replacements: { ...range } }
    )
    const localDate = zonedDateTime(timezone)

    return {
      rows: rows.map((r) => ({
        name: `${r.clientName ?? ''} ${r.clientLastName ?? ''}`.trim(),
        document: r.ccClient ?? '',
        phone: r.clientNumber ?? '',
        email: r.email ?? '',
        createdAt: localDate(instantOf(r.createdAt))
      }))
    }
  }

  /**
   * Normalizes a filter value into a string array.
   */
  private asArray(value: string | string[] | undefined): string[] {
    if (!value) return []

    return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean)
  }
}
