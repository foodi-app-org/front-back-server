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
import { QueryTypes, type Sequelize } from 'sequelize'

import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getPeriodRange, toStoredUtcFormat } from '@shared/utils/period-range.utils'
import { getTenantName } from '@shared/utils/tenant.utils'
import { STATUS_ORDER_MODEL } from '@modules/status_order/infrastructure/db/sequelize/models/sequelize-status_orders.model'
import { ORDER_STATUS_TYPE_MODEL } from '@modules/status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { MODEL_SALE_REFUNDS, MODEL_SALE_REFUND_ITEMS } from '@modules/sales_refunds/infrastructure/db/sequelize/models/sequelize-sale-refunds.model'
import { SALE_TAX_LINE_MODEL } from '@modules/status_order/infrastructure/db/sequelize/models/sequelize-sale-tax-line.model'
import { PRODUCT_MODEL_SOLD } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product-sold.model'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { conceptMovementsMinor } from '@modules/accounting/application/accounting-queries'

import {
  TAX_PAYABLE_FAMILIES, buildActivityRows, buildTaxReport, reconcileTaxReport, taxReportDays, type TaxActivityAggregateRow,
  type TaxActivityRow, type TaxTimingRow,
  type TaxAggregateRow, type TaxLedgerMovement, type TaxPayableConcept, type TaxReport,
  buildUnclassifiedSummary, type TaxUnclassifiedSummary
} from '../domain/tax-report'
import { TAX_CATALOG, isTaxCode } from '../domain/tax-catalog'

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
      FROM "${t}.${m.SALE_TAX_LINE_MODEL}" stl
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = stl."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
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
      FROM "${t}.${m.PRODUCT_SOLD_MODEL ?? PRODUCT_MODEL_SOLD}" pms
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."pCodeRef" = pms."pCodeRef"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE o."idStore" = :idStore
        AND ty."state" = :concluded
        AND pms."taxKind" IS NOT NULL
        AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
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
      FROM "${t}.${m.SALE_TAX_LINE_MODEL}" stl
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = stl."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      LEFT JOIN (
        SELECT pms."pCodeRef" AS "pCodeRef", pms."taxCode" AS "taxCode",
               SUM(pms."taxBase") AS "base", SUM(pms."taxAmount") AS "tax"
        FROM "${t}.${m.PRODUCT_SOLD_MODEL ?? PRODUCT_MODEL_SOLD}" pms
        WHERE pms."taxKind" IS NOT NULL
        GROUP BY pms."pCodeRef", pms."taxCode"
      ) mer ON mer."pCodeRef" = o."pCodeRef" AND mer."taxCode" = stl."taxCode"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND o."taxDeliveryTotal" IS NOT NULL AND o."taxDeliveryTotal" <> 0
        AND stl."taxCode" = o."taxDeliveryCode"
        AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
      GROUP BY stl."taxCode", stl."taxKind", stl."rate", stl."family", stl."dianCode";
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
  const replacements = { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range }
  const rows = await db.query<TaxActivityAggregateRow>(taxReportActivitySql(tenant, tables), { type: QueryTypes.SELECT, replacements })
  const delivery = await db.query<TaxAggregateRow>(taxReportDeliverySql(tenant, tables), { type: QueryTypes.SELECT, replacements })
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
      FROM "${t}.${m.PRODUCT_SOLD_MODEL ?? PRODUCT_MODEL_SOLD}" pms
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."pCodeRef" = pms."pCodeRef"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE o."idStore" = :idStore
        AND ty."state" = :concluded
        AND pms."taxSource" = 'UNCLASSIFIED'
        AND o."createdAt" >= :startAt AND o."createdAt" < :endAt;
      `

export async function queryTaxReportUnclassified (
  db: Pick<Sequelize, 'query'>,
  tenant: string,
  idStore: string,
  fromDate: string,
  toDate: string,
  tables: TaxReportTables = TAX_REPORT_TABLES
): Promise<TaxUnclassifiedSummary> {
  const [row] = await db.query<{ base: unknown, lineCount: unknown, saleCount: unknown }>(taxReportUnclassifiedSql(tenant, tables), {
    type: QueryTypes.SELECT,
    replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...taxReportRange(fromDate, toDate) }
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
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      LEFT JOIN (
        SELECT stl."saleId" AS "saleId", stl."taxCode" AS "taxCode", MAX(stl."family") AS "family", MAX(stl."dianCode") AS "dianCode"
        FROM "${t}.${m.SALE_TAX_LINE_MODEL}" stl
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
  const sales = await db.query<TaxAggregateRow>(taxReportSalesSql(tenant, tables), {
    type: QueryTypes.SELECT,
    replacements: { idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range }
  })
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
             SUM(CASE WHEN o."createdAt" >= :startAt AND o."createdAt" < :endAt THEN stl."tax" ELSE -stl."tax" END) AS "tax"
      FROM ${tx.table(m.SALE_TAX_LINE_MODEL)} stl
      INNER JOIN ${tx.table(m.STATUS_ORDER_MODEL)} o ON o."stPId" = stl."saleId"
      INNER JOIN ${tx.table(m.ORDER_STATUS_TYPE_MODEL)} ty ON o."idStatus" = ty."idStatus"
      INNER JOIN (
        SELECT p."saleId" AS "saleId", MIN(p."confirmedAt") AS "paidAt"
        FROM ${tx.table('sale_payments')} p
        WHERE p."idStore" = :idStore AND p."direction" = 'COLLECTION' AND p."status" = 'CONFIRMED'
        GROUP BY p."saleId"
      ) pay ON pay."saleId" = stl."saleId"
      WHERE stl."idStore" = :idStore
        AND ty."state" = :concluded
        AND ((o."createdAt" >= :startAt AND o."createdAt" < :endAt) OR (pay."paidAt" >= :payStart AND pay."paidAt" < :payEnd))
        AND NOT ((o."createdAt" >= :startAt AND o."createdAt" < :endAt) AND (pay."paidAt" >= :payStart AND pay."paidAt" < :payEnd))
      GROUP BY stl."taxCode", stl."family", stl."dianCode";
      `

export async function readTaxTimingRows (tx: TransactionPort, idStore: string, fromDate: string, toDate: string, tables: TaxReportTables = TAX_REPORT_TABLES): Promise<TaxTimingRow[]> {
  const range = taxReportRange(fromDate, toDate)
  return await tx.query<TaxTimingRow>(taxReportTimingSql(tx, tables), {
    idStore, concluded: TAX_REPORT_CONCLUDED_STATE, ...range, payStart: isoBound(range.startAt), payEnd: isoBound(range.endAt)
  })
}

export async function loadTaxReport (idStore: string, from: Date, to: Date): Promise<TaxReport> {
  const { fromDate, toDate } = taxReportDays(from, to)
  const sequelize = models.SaleTaxLine.sequelize
  if (!sequelize) throw new Error('Sequelize instance is not available')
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
