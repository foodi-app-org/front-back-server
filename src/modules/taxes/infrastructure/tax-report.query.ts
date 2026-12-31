import { QueryTypes, type Sequelize } from 'sequelize'
import { conceptMovementsMinor } from '@modules/accounting/application/accounting-queries'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { PRODUCT_MODEL_SOLD } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product-sold.model'
import { MODEL_SALE_REFUND_ITEMS,MODEL_SALE_REFUNDS } from '@modules/sales_refunds/infrastructure/db/sequelize/models/sequelize-sale-refunds.model'
import { SALE_TAX_LINE_MODEL } from '@modules/status_order/infrastructure/db/sequelize/models/sequelize-sale-tax-line.model'
import { STATUS_ORDER_MODEL } from '@modules/status_order/infrastructure/db/sequelize/models/sequelize-status_orders.model'
import {
msOf,type SaleHistoryViews,   salePartitionKeys, type SalePartitionTables,
salePartitionTables,   saleViewsForTenant, saleViewsForTenantInRange, saleViewsOf, unionPerPartition } from '@modules/status_order/infrastructure/persistence/sale-history.views'
import { ORDER_STATUS_TYPE_MODEL } from '@modules/status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
/**
 * TAX-2.7: lectura del reporte fiscal desde sale_tax_lines (snapshot inmutable por tarifa).
 *
 * Ventas válidas = misma regla que los reportes de ventas (report-data.service.ts):
 * `orders_statuses_types.state = 4` (concluida). Anuladas, pendientes y no pagadas quedan fuera.
 * Rango por fecha de la venta (`orders_statuses.createdAt`) en días civiles de America/Bogota,
 * semiabierto [00:00 del día inicial, 00:00 del día siguiente al final).
 *
 * Devoluciones (TAX-2.5): reparto persistido en sale_refund_items (taxCode, taxRate, taxBaseMinor,
 * taxAmountMinor en centavos), solo en devoluciones con `sale_refunds.taxEngineVersion ≥ 1`.
 * Efectivas = `status = 'COMPLETED'` (misma regla que los reportes de ventas). Se imputan por
 * FECHA DE LA DEVOLUCIÓN (`confirmedAt`, texto ISO) en los mismos días civiles de Bogotá: el
 * periodo fiscal declara la devolución cuando ocurre, aunque la venta sea de un periodo anterior.
 */
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getPeriodRange, toStoredUtcFormat } from '@shared/utils/period-range.utils'
import { getTenantName } from '@shared/utils/tenant.utils'

import { isTaxCode,TAX_CATALOG } from '../domain/tax-catalog'
import {
buildActivityRows, buildTaxReport, buildUnclassifiedSummary, reconcileTaxReport, TAX_PAYABLE_FAMILIES, type TaxActivityAggregateRow,
  type TaxActivityRow, type TaxAggregateRow, type TaxLedgerMovement, type TaxPayableConcept, type TaxReport,
taxReportDays, type TaxTimingRow,
type TaxUnclassifiedSummary
} from '../domain/tax-report'

/**
 * D8 (decisión): el periodo FISCAL se corta en la hora legal de Colombia (America/Bogota) aunque el
 * comercio configure otra zona para mostrar: las declaraciones de IVA/INC ante la DIAN y el libro
 * contable (`accounting/domain/journal.ts` businessDate, cuyos callers no pasan zona → Bogotá) usan
 * días civiles colombianos, y el reporte de impuestos debe cuadrar con el diario. Un exporte que
 * incluye un reporte fiscal usa esta misma zona para TODOS sus reportes (ver ReportRequestService),
 * así byDay y el reporte fiscal del mismo archivo cortan el día igual.
 */
export const TAX_REPORT_TIMEZONE = 'America/Bogota'
/** Estado de venta concluida (igual que ORDER_STATE_CONCLUDED de los reportes de ventas). */
export const TAX_REPORT_CONCLUDED_STATE = 4

export interface TaxReportTables {
  STATUS_ORDER_MODEL: string
  ORDER_STATUS_TYPE_MODEL: string
  SALE_TAX_LINE_MODEL: string
  SALE_REFUNDS_MODEL: string
  SALE_REFUND_ITEMS_MODEL: string
  /** R5.04: líneas vendidas (snapshot con eaId). Opcional: por defecto product_models_sold. */
  PRODUCT_SOLD_MODEL?: string
  /** ADR-P10: proyecciones del historial ligero. Con ellas no se usan las tablas de venta anteriores. */
  views?: Pick<SaleHistoryViews, 'orders' | 'sold' | 'taxLines'>
}

/** Tabla o proyección de cada fuente de venta (las pruebas pueden pasar tablas propias sin `views`). */
const ordersOf = (t: string, m: TaxReportTables): string => m.views?.orders ??
  `(SELECT *, ${msOf('"createdAt"')} AS "createdAtMs" FROM "${t}.${m.STATUS_ORDER_MODEL}")`
const soldOf = (t: string, m: TaxReportTables): string => m.views?.sold ?? `"${t}.${m.PRODUCT_SOLD_MODEL ?? PRODUCT_MODEL_SOLD}"`
const taxLinesOf = (t: string, m: TaxReportTables): string => m.views?.taxLines ?? `"${t}.${m.SALE_TAX_LINE_MODEL}"`
/**
 * Las tablas por defecto pasan a las proyecciones del comercio; unas tablas explícitas se respetan.
 * Con `range` (ventas creadas en ese rango almacenado) solo se leen esos trimestres y cada brazo filtra por
 * su índice de fecha: válido solo si cada venta de la consulta está acotada a ese mismo rango (ventas,
 * actividad, domicilio, sin clasificar). Las devoluciones y el desfase de cobro leen ventas de otros periodos.
 */
const withViews = async (tenant: string, m: TaxReportTables, range?: { startAt: string, endAt: string }): Promise<TaxReportTables> => {
  if (m !== TAX_REPORT_TABLES || m.views) return m
  if (!range) return { ...m, views: await saleViewsForTenant(tenant) }

  return { ...m, views: await saleViewsForTenantInRange(tenant, { fromMs: Date.parse(isoBound(range.startAt)), toMs: Date.parse(isoBound(range.endAt)) }) }
}

export const TAX_REPORT_TABLES: TaxReportTables = {
  STATUS_ORDER_MODEL, ORDER_STATUS_TYPE_MODEL, SALE_TAX_LINE_MODEL,
  SALE_REFUNDS_MODEL: MODEL_SALE_REFUNDS, SALE_REFUND_ITEMS_MODEL: MODEL_SALE_REFUND_ITEMS
}

/** SQL por tarifa (misma convención de tablas `"tenant.tabla"` que report-data.helpers). */
export const taxReportSalesSql = (t: string, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT stl."taxCode" AS "taxCode", stl."taxKind" AS "taxKind", stl."rate" AS "rate",
             stl."family" AS "family", stl."dianCode" AS "dianCode",
             SUM(stl."base") AS "base", SUM(stl."tax") AS "tax", COUNT(DISTINCT stl."saleId") AS "saleCount"
      FROM ${taxLinesOf(t, m)} stl
      INNER JOIN ${ordersOf(t, m)} o ON o."stPId" = stl."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}
      GROUP BY stl."taxCode", stl."taxKind", stl."rate", stl."family", stl."dianCode"
      ORDER BY stl."taxCode", stl."rate";
      `

/**
 * R5.04: mercancía vendida por actividad (eaId congelado en la línea) y tarifa. Mismas ventas válidas y
 * rango que `taxReportSalesSql`; solo líneas con snapshot fiscal (taxKind no nulo).
 */
export const taxReportActivitySql = (t: string, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT pms."eaId" AS "eaId", pms."taxCode" AS "taxCode", pms."taxKind" AS "taxKind", pms."taxRate" AS "rate",
             pms."taxFamily" AS "family", pms."taxDianCode" AS "dianCode",
             SUM(pms."taxBase") AS "base", SUM(pms."taxAmount") AS "tax", COUNT(DISTINCT o."stPId") AS "saleCount"
      FROM ${soldOf(t, m)} pms
      INNER JOIN ${ordersOf(t, m)} o ON o."pCodeRef" = pms."pCodeRef"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE o."idStore" = :idStore
        AND ty."state" = :concluded
        AND pms."taxKind" IS NOT NULL
        AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}
      GROUP BY pms."eaId", pms."taxCode", pms."taxKind", pms."taxRate", pms."taxFamily", pms."taxDianCode";
      `

/**
 * H3: impuesto del domicilio propio por tarifa. sale_tax_lines guarda mercancía + domicilio fusionados
 * (mergeDeliveryTax) sin marca de origen, y la cabecera solo guarda `taxDeliveryTotal`/`taxDeliveryCode`
 * (sin base). Por eso, en las ventas con domicilio gravado, la fila es el residuo por venta y tarifa del
 * código del domicilio: sale_tax_lines − snapshot de mercancía (product_models_sold). El cobro exige que
 * ambos snapshots cuadren antes del commit, así que el residuo es exactamente el domicilio y Σ cuadra con
 * `taxReportSalesSql` (mismas ventas válidas y rango).
 * H9: la mercancía se une por (venta, código) sin tarifa: en una venta el código fija la tarifa (una sola
 * `taxAt`), y comparar `rate` (DECIMAL vs `taxRate`, NULL en PER_UNIT, escalas distintas) puede no casar
 * y reportar toda la mercancía como domicilio. El domicilio siempre es PERCENT con tarifa > 0
 * (resolveDeliveryTax); el filtro por `taxDeliveryCode` deja fuera la bolsa y demás códigos.
 */
export const taxReportDeliverySql = (t: string, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT stl."taxCode" AS "taxCode", stl."taxKind" AS "taxKind", stl."rate" AS "rate",
             stl."family" AS "family", stl."dianCode" AS "dianCode",
             SUM(stl."base" - COALESCE(mer."base", 0)) AS "base", SUM(stl."tax" - COALESCE(mer."tax", 0)) AS "tax",
             COUNT(DISTINCT stl."saleId") AS "saleCount"
      FROM ${taxLinesOf(t, m)} stl
      INNER JOIN ${ordersOf(t, m)} o ON o."stPId" = stl."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      LEFT JOIN (
        SELECT pms."pCodeRef" AS "pCodeRef", pms."taxCode" AS "taxCode",
               SUM(pms."taxBase") AS "base", SUM(pms."taxAmount") AS "tax"
        FROM ${soldOf(t, m)} pms
        WHERE pms."taxKind" IS NOT NULL
        GROUP BY pms."pCodeRef", pms."taxCode"
      ) mer ON mer."pCodeRef" = o."pCodeRef" AND mer."taxCode" = stl."taxCode"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND o."taxDeliveryTotal" IS NOT NULL AND o."taxDeliveryTotal" <> 0
        AND stl."taxCode" = o."taxDeliveryCode"
        AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}
      GROUP BY stl."taxCode", stl."taxKind", stl."rate", stl."family", stl."dianCode";
      `

/**
 * Ventas por actividad y sin clasificar con las tablas por defecto: una rama por trimestre del rango que entra
 * por sale_index (estado, trimestre, fecha) y une venta y líneas por saleNo (enteros, índices del trimestre).
 * Unir las proyecciones de líneas y ventas por pCodeRef materializaba ambas uniones completas (8 s en frío
 * con 416 mil ventas). Cada venta vive en un solo trimestre: sumas y COUNT(DISTINCT venta) por rama se suman.
 */
const partitionsOfRange = async (db: Pick<Sequelize, 'query'>, tenant: string, range: { startAt: string, endAt: string }) => {
  const port = {
    query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
    table: (name: string) => `"${tenant}.${name}"`
  }
  const fromMs = Date.parse(isoBound(range.startAt))
  const toMs = Date.parse(isoBound(range.endAt))

  return { fromMs, toMs, parts: await salePartitionTables(port, await salePartitionKeys(port, { fromMs, toMs })) }
}
const concludedLinesSql = (t: string, p: SalePartitionTables, m: TaxReportTables, where: string): string => `
        FROM ${p.index} i JOIN ${p.sale} s ON s."saleNo" = i."saleNo" JOIN ${p.line} l ON l."saleNo" = s."saleNo"
        WHERE i."partitionKey" = '${p.key}' AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs
          AND i."idStatus" IN (SELECT ty."idStatus" FROM "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty WHERE ty."state" = :concluded)
          AND ${where}`

export const taxReportActivityPartitionedSql = (t: string, parts: readonly SalePartitionTables[], m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT "eaId", "taxCode", "taxKind", "rate", "family", "dianCode", SUM("base") AS "base", SUM("tax") AS "tax", SUM("saleCount") AS "saleCount"
      FROM (${unionPerPartition(parts, p => `
        SELECT l."eaId" AS "eaId", l."taxCode" AS "taxCode", l."taxKind" AS "taxKind", l."taxRate" AS "rate", l."taxFamily" AS "family",
               l."taxDianCode" AS "dianCode", SUM(l."taxBase") AS "base", SUM(l."taxAmount") AS "tax", COUNT(DISTINCT s."saleId") AS "saleCount"
        ${concludedLinesSql(t, p, m, 'l."taxKind" IS NOT NULL')}
        GROUP BY l."eaId", l."taxCode", l."taxKind", l."taxRate", l."taxFamily", l."taxDianCode"`,
      'SELECT NULL AS "eaId", NULL AS "taxCode", NULL AS "taxKind", NULL AS "rate", NULL AS "family", NULL AS "dianCode", NULL AS "base", NULL AS "tax", NULL AS "saleCount" WHERE 1 = 0')}) x
      GROUP BY "eaId", "taxCode", "taxKind", "rate", "family", "dianCode";
      `

export const taxReportUnclassifiedPartitionedSql = (t: string, parts: readonly SalePartitionTables[], m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT SUM("base") AS "base", COALESCE(SUM("lineCount"), 0) AS "lineCount", COALESCE(SUM("saleCount"), 0) AS "saleCount"
      FROM (${unionPerPartition(parts, p => `
        SELECT SUM(l."taxBase") AS "base", COUNT(*) AS "lineCount", COUNT(DISTINCT s."saleId") AS "saleCount"
        ${concludedLinesSql(t, p, m, 'l."taxSource" = \'UNCLASSIFIED\'')}`,
      'SELECT NULL AS "base", 0 AS "lineCount", 0 AS "saleCount" WHERE 1 = 0')}) x;
      `

export async function queryTaxReportByActivity (
  db: Pick<Sequelize, 'query'>,
  tenant: string,
  idStore: string,
  fromDate: string,
  toDate: string,
  activities: (eaIds: string[]) => Promise<ReadonlyMap<string, { code: string, name: string }>>,
  tables: TaxReportTables = TAX_REPORT_TABLES
): Promise<TaxActivityRow[]> {
  const range = taxReportRange(fromDate, toDate)
  const partitioned = tables === TAX_REPORT_TABLES ? await partitionsOfRange(db, tenant, range) : null
  const scoped = await withViews(tenant, tables, range)

  tables = await withViews(tenant, tables)
  const replacements = { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range }
  const rows = partitioned
    ? await db.query<TaxActivityAggregateRow>(taxReportActivityPartitionedSql(tenant, partitioned.parts), {
      type: QueryTypes.SELECT, replacements: { ...replacements, fromMs: partitioned.fromMs, toMs: partitioned.toMs }
    })
    : await db.query<TaxActivityAggregateRow>(taxReportActivitySql(tenant, scoped), { type: QueryTypes.SELECT, replacements })
  const delivery = await db.query<TaxAggregateRow>(taxReportDeliverySql(tenant, scoped), { type: QueryTypes.SELECT, replacements })
  // H3: mismas devoluciones (regla y periodo) que queryTaxReport.
  const refunds = await db.query<TaxAggregateRow>(taxReportRefundsSql(tenant, tables), {
    type: QueryTypes.SELECT,
    replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, refundStart: isoBound(range.startAt), refundEnd: isoBound(range.endAt) }
  })
  const eaIds = [...new Set(rows.map(row => row.eaId).filter((id): id is string => Boolean(id)))]

  return buildActivityRows(rows, eaIds.length ? await activities(eaIds) : new Map(), { delivery, refunds })
}

/**
 * D-13 (RT-03-04): líneas vendidas NO_GRAVADO por falta de clasificación (taxSource UNCLASSIFIED), mismas
 * ventas válidas y rango que `taxReportSalesSql`. Ventas anteriores a la columna (null) no cuentan.
 */
export const taxReportUnclassifiedSql = (t: string, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT SUM(pms."taxBase") AS "base", COUNT(*) AS "lineCount", COUNT(DISTINCT o."stPId") AS "saleCount"
      FROM ${soldOf(t, m)} pms
      INNER JOIN ${ordersOf(t, m)} o ON o."pCodeRef" = pms."pCodeRef"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE o."idStore" = :idStore
        AND ty."state" = :concluded
        AND pms."taxSource" = 'UNCLASSIFIED'
        AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')};
      `

/** La tienda aún no tiene la columna `taxSource` (SQLite y PostgreSQL). */
export const isMissingTaxSource = (error: unknown): boolean =>
  /no such column:?[^\n]*\btaxSource\b|column [^\n]*\btaxSource\b[^\n]* does not exist/i.test(error instanceof Error ? error.message : String(error))

export async function queryTaxReportUnclassified (
  db: Pick<Sequelize, 'query'>,
  tenant: string,
  idStore: string,
  fromDate: string,
  toDate: string,
  tables: TaxReportTables = TAX_REPORT_TABLES
): Promise<TaxUnclassifiedSummary> {
  const range = taxReportRange(fromDate, toDate)
  const partitioned = tables === TAX_REPORT_TABLES ? await partitionsOfRange(db, tenant, range) : null
  const [row] = await db.query<{ base: unknown, lineCount: unknown, saleCount: unknown }>(
    partitioned ? taxReportUnclassifiedPartitionedSql(tenant, partitioned.parts) : taxReportUnclassifiedSql(tenant, await withViews(tenant, tables, range)), {
      type: QueryTypes.SELECT,
      replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range, ...(partitioned ? { fromMs: partitioned.fromMs, toMs: partitioned.toMs } : {}) }
    })

  return buildUnclassifiedSummary(row)
}

/** Código y nombre de las actividades (catálogo público economic_activities). */
const readActivities = async (eaIds: string[]): Promise<ReadonlyMap<string, { code: string, name: string }>> => {
  const rows = await models.EconomicActivity.schema(MigrationFolder.Public).findAll({
    where: { eaId: eaIds }, attributes: ['eaId', 'eaCode', 'eaName'], raw: true
  }) as Array<{ eaId: string, eaCode: string, eaName: string }>

  return new Map(rows.map(row => [row.eaId, { code: String(row.eaCode), name: String(row.eaName ?? '') }]))
}

/**
 * Devuelto por tarifa (centavos → pesos) de devoluciones efectivas confirmadas en el rango. H7: solo de
 * ventas concluidas, como las ventas (una anulación crea devolución y deja la venta RECHAZADA: ni una ni otra).
 * R9.06 (N28): familia/tributo DIAN congelados de la VENTA original (sale_tax_lines por venta y código: en una
 * venta un código tiene una sola familia, la del catálogo al vender); venta sin congelar → null → catálogo vigente.
 */
export const taxReportRefundsSql = (t: string, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT i."taxCode" AS "taxCode", i."taxRate" AS "rate", f."family" AS "family", f."dianCode" AS "dianCode",
             SUM(i."taxBaseMinor") / 100.0 AS "base", SUM(i."taxAmountMinor") / 100.0 AS "tax"
      FROM "${t}.${m.SALE_REFUNDS_MODEL}" r
      INNER JOIN "${t}.${m.SALE_REFUND_ITEMS_MODEL}" i ON i."refundId" = r."id" AND i."idStore" = r."idStore"
      INNER JOIN ${ordersOf(t, m)} o ON o."stPId" = r."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      LEFT JOIN (
        SELECT stl."saleId" AS "saleId", stl."taxCode" AS "taxCode", MAX(stl."family") AS "family", MAX(stl."dianCode") AS "dianCode"
        FROM ${taxLinesOf(t, m)} stl
        GROUP BY stl."saleId", stl."taxCode"
      ) f ON f."saleId" = r."saleId" AND f."taxCode" = i."taxCode"
      WHERE r."idStore" = :idStore
        AND r."status" = 'COMPLETED'
        AND ty."state" = :concluded
        AND r."taxEngineVersion" >= 1
        AND i."taxCode" IS NOT NULL
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
      GROUP BY i."taxCode", i."taxRate", f."family", f."dianCode";
      `

/** sale_refund_items no guarda taxKind: se toma del catálogo para casar con la fila de ventas. */
const refundKind = (code: unknown): string => isTaxCode(code) ? TAX_CATALOG[code].kind : 'PERCENT'
/** confirmedAt es texto ISO-8601: mismos límites que report-data.service (refundBounds). */
const isoBound = (stored: string): string => new Date(stored.trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z')).toISOString()

/** Rango almacenado [startAt, endAt) de días civiles en Bogotá (mismo formato que los reportes). */
export const taxReportRange = (fromDate: string, toDate: string): { startAt: string, endAt: string } => {
  const range = getPeriodRange({ preset: 'custom', from: fromDate, to: toDate, timezone: TAX_REPORT_TIMEZONE })

  return { startAt: toStoredUtcFormat(range.startAt), endAt: toStoredUtcFormat(range.endAt) }
}

export async function queryTaxReport (
  db: Pick<Sequelize, 'query'>,
  tenant: string,
  idStore: string,
  fromDate: string,
  toDate: string,
  tables: TaxReportTables = TAX_REPORT_TABLES
): Promise<TaxReport> {
  const range = taxReportRange(fromDate, toDate)
  const sales = await db.query<TaxAggregateRow>(taxReportSalesSql(tenant, await withViews(tenant, tables, range)), {
    type: QueryTypes.SELECT,
    replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range }
  })

  tables = await withViews(tenant, tables)
  const refundRows = await db.query<Omit<TaxAggregateRow, 'taxKind'>>(taxReportRefundsSql(tenant, tables), {
    type: QueryTypes.SELECT,
    replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, refundStart: isoBound(range.startAt), refundEnd: isoBound(range.endAt) }
  })
  const refunds = refundRows.map(row => ({ ...row, taxKind: refundKind(row.taxCode) }))

  return buildTaxReport({ from: fromDate, to: toDate, sales, refunds })
}

/**
 * R3.03: movimiento neto de las cuentas de impuestos por pagar (2408/2495 por defecto) en los mismos
 * días civiles de Colombia del reporte (accountingDate = businessDate en America/Bogota).
 */
export async function readTaxLedgerMovements (tx: TransactionPort, idStore: string, fromDate: string, toDate: string): Promise<TaxLedgerMovement[]> {
  const concepts = Object.keys(TAX_PAYABLE_FAMILIES) as TaxPayableConcept[]
  const rows = await conceptMovementsMinor(tx, idStore, concepts, { from: fromDate, to: toDate })

  return rows.map(row => ({ ...row, concept: row.concept as TaxPayableConcept }))
}

/**
 * H6: impuesto (pesos, con signo) por taxCode de ventas concluidas cuyo día de venta (reporte) y día de
 * pago confirmado (diario, posting-rules businessDate(confirmedAt)) caen en periodos distintos:
 * + venta del periodo cobrada fuera; − cobro del periodo de una venta de otro periodo. Mismos días de Bogotá.
 */
export const taxReportTimingSql = (tx: Pick<TransactionPort, 'table'>, m: TaxReportTables = TAX_REPORT_TABLES): string => `
      SELECT stl."taxCode" AS "taxCode", stl."family" AS "family", stl."dianCode" AS "dianCode",
             SUM(CASE WHEN o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')} THEN stl."tax" ELSE -stl."tax" END) AS "tax"
      FROM ${m.views?.taxLines ?? tx.table(m.SALE_TAX_LINE_MODEL)} stl
      INNER JOIN ${m.views?.orders ?? tx.table(m.STATUS_ORDER_MODEL)} o ON o."stPId" = stl."saleId"
      INNER JOIN ${tx.table(m.ORDER_STATUS_TYPE_MODEL)} ty ON o."idStatus" = ty."idStatus"
      INNER JOIN (
        SELECT p."saleId" AS "saleId", MIN(p."confirmedAt") AS "paidAt"
        FROM ${tx.table('sale_payments')} p
        WHERE p."idStore" = :idStore AND p."direction" = 'COLLECTION' AND p."status" = 'CONFIRMED'
        GROUP BY p."saleId"
      ) pay ON pay."saleId" = stl."saleId"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND ((o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}) OR (pay."paidAt" >= :payStart AND pay."paidAt" < :payEnd))
        AND NOT ((o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}) AND (pay."paidAt" >= :payStart AND pay."paidAt" < :payEnd))
      GROUP BY stl."taxCode", stl."family", stl."dianCode";
      `

export async function readTaxTimingRows (tx: TransactionPort, idStore: string, fromDate: string, toDate: string, tables: TaxReportTables = TAX_REPORT_TABLES): Promise<TaxTimingRow[]> {
  const range = taxReportRange(fromDate, toDate)
  const resolved = tables === TAX_REPORT_TABLES && !tables.views ? { ...tables, views: await saleViewsOf(tx) } : tables

  return await tx.query<TaxTimingRow>(taxReportTimingSql(tx, resolved), {
    idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range, payStart: isoBound(range.startAt), payEnd: isoBound(range.endAt)
  })
}

export async function loadTaxReport (idStore: string, from: Date, to: Date): Promise<TaxReport> {
  const { fromDate, toDate } = taxReportDays(from, to)
  const sequelize = connect()
  const report = await queryTaxReport(sequelize, getTenantName(idStore), idStore, fromDate, toDate)
  // Igual que accounting.resolver: transacción con escritura solo porque la primera lectura puede crear el esquema.
  const { ledger, timing } = await new SequelizeCashRepository(idStore).transaction(async tx => ({
    ledger: await readTaxLedgerMovements(tx, idStore, fromDate, toDate),
    timing: await readTaxTimingRows(tx, idStore, fromDate, toDate)
  }))
  // R5.04: informativo; si falla (p. ej. migración pendiente) el reporte fiscal sigue respondiendo.
  const byActivity = await queryTaxReportByActivity(sequelize, getTenantName(idStore), idStore, fromDate, toDate, readActivities)
    .catch((error: unknown) => {
      console.warn('[taxes] taxReport.byActivity unavailable:', error instanceof Error ? error.message : error)

      return null
    })
  // D-13: informativo, igual que byActivity.
  const unclassified = await queryTaxReportUnclassified(sequelize, getTenantName(idStore), idStore, fromDate, toDate)
    .catch((error: unknown) => {
      console.warn('[taxes] taxReport.unclassified unavailable:', error instanceof Error ? error.message : error)

      return null
    })

  return { ...report, reconciliation: reconcileTaxReport(report, ledger, timing), byActivity, unclassified }
}
