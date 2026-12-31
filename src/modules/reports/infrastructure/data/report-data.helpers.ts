/**
 * @file report-data.helpers.ts
 * @description Pure, dependency-free helpers for report data shaping. Kept
 * separate from `report-data.service.ts` so they can be unit-tested without
 * loading the Sequelize/DB layer.
 */

import { DateTime } from 'luxon'
import { ownerProductActiveSql } from '@modules/product_extra/infrastructure/owner-product-active.sql'
import { getBucketKey } from '@shared/utils/period-range.utils'

import { ORIGINAL_MINOR_SQL } from '../../../sales/infrastructure/persistence/sale-amounts.sql'
import { isCorrectionRefundSql } from '../../../sales/infrastructure/queries/period-corrections'
import type { SalePartitionTables } from '../../../status_order/infrastructure/persistence/sale-history.views'
import {
 msOf, saleTimestampSql, unionPerPartition
} from '../../../status_order/infrastructure/persistence/sale-history.views'

/** Aggregated base-product sales line (revenue excludes extras). */
export interface SalesProductAggregate {
  product: string | null
  units: number | string | null
  total: number | string | null
}

/** Aggregated sold-extra line, carrying its parent product name. */
export interface SalesExtraAggregate {
  product: string | null
  parent: string | null
  units: number | string | null
  total: number | string | null
}

/** A combined sales-by-product row with type/parent discrimination. */
export interface SalesByProductRow {
  // Index signature so rows are assignable to the exporter's generic row shape.
  [key: string]: string | number | boolean | null
  type: 'Producto' | 'Complemento'
  product: string
  parent: string
  units: number
  total: number
}

/**
 * Combines base-product and sold-extra aggregates into the final
 * sales-by-product rows (Option A). Pure and DB-independent so the
 * no-double-counting rule is unit-testable.
 *
 * Invariants:
 * - Each line's net amount is split between the product and its extras in SQL
 *   (see `netPart`), so extra rows are purely additive and the rows add up to
 *   the net sales of the period.
 * - Extras are emitted as independent rows (`type = 'Complemento'`) with their
 *   `parent` product name for traceability.
 * - The combined set is ranked by units desc; `limit` (topProducts) is applied
 *   AFTER merging so the ranking spans products and extras together.
 *
 * @param productRows - Base product aggregates.
 * @param extraRows - Sold-extra aggregates.
 * @param limit - Optional cap for the top ranking.
 * @returns Ordered, discriminated rows ready for export.
 */
export const combineSalesByProductRows = (
  productRows: SalesProductAggregate[],
  extraRows: SalesExtraAggregate[],
  limit?: number
): SalesByProductRow[] => {
  const allRows: SalesByProductRow[] = [
    ...productRows.map((r) => ({
      type: 'Producto' as const,
      product: r.product ?? 'Producto',
      parent: '',
      units: Number(r.units ?? 0),
      total: Number(r.total ?? 0)
    })),
    ...extraRows.map((r) => ({
      type: 'Complemento' as const,
      product: r.product ?? 'Complemento',
      parent: r.parent ?? '',
      units: Number(r.units ?? 0),
      total: Number(r.total ?? 0)
    }))
  ]

  // Stable order for ties so a shared ranking and a top-N slice always agree.
  allRows.sort((a, b) => b.units - a.units || b.total - a.total ||
    a.product.localeCompare(b.product, 'es') || a.parent.localeCompare(b.parent, 'es') || a.type.localeCompare(b.type))

  return limit ? allRows.slice(0, limit) : allRows
}

/**
 * Model/table names needed to build report SQL. Injected so the same SQL used
 * in production can be exercised verbatim by integration tests against a
 * controlled database.
 */
export interface ReportSqlModels {
  PRODUCT_MODEL: string
  EXTRA_PRODUCT_MODEL: string
  ORDER_STATUS_TYPE_MODEL: string
  PAYMENT_METHOD_MODEL: string
  /**
   * Light sale history (ADR-P10), resolved for the report's period: `parts` are the partitions
   * holding sales created in [:startAt, :endAt), `refundParts` those holding the sales refunded in
   * [:refundStart, :refundEnd). Each builder writes its statement once per partition over the
   * physical tables (sale_index → header/lines by integer keys), never through a projection.
   */
  parts: readonly SalePartitionTables[]
  refundParts: readonly SalePartitionTables[]
}

/**
 * Sales of the period inside one partition (concluded by default): sale_index `i`, status type `ty` and `joins`.
 * The status filter is an IN list over sale_index so SQLite drives it by the status + period index (a join on
 * the status type made it walk the whole partition: 2,3 s instead of 16 ms for a quarter of 400 k sales).
 */
const salesOfPeriod = (t: string, m: ReportSqlModels, p: SalePartitionTables, joins = '', state = '= :concluded'): string => `
        FROM ${p.index} i
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON ty."idStatus" = i."idStatus"
        ${joins}
        WHERE i."idStatus" IN (SELECT st."idStatus" FROM "${t}.${m.ORDER_STATUS_TYPE_MODEL}" st WHERE st."state" ${state})
          AND i."partitionKey" = '${p.key}'
          AND i."createdAtMs" >= ${msOf(':startAt')} AND i."createdAtMs" < ${msOf(':endAt')}`
/** Completed refunds confirmed in the period of concluded sales held by partition `p` (`r`, `o` = sale_index). */
const refundsOfPeriod = (t: string, m: ReportSqlModels, p: SalePartitionTables): string => `
        FROM "${t}.sale_refunds" r
        INNER JOIN ${p.index} o ON o."saleId" = r."saleId" AND o."partitionKey" = '${p.key}'
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"`
/** Integer centavos of a decimal column (or product of columns), rounded once. */
const minorOf = (value: string): string => `CAST(ROUND(100 * COALESCE(${value}, 0)) AS BIGINT)`
/**
 * Part of `total` accumulated by the first `upTo` of `weight`, rounded half away from zero; the last one takes the
 * whole `total`. The difference between consecutive accumulated parts splits `total` exactly, residue included.
 */
const netPart = (total: string, upTo: string, weight: string): string =>
  `CASE WHEN ${upTo} >= ${weight} THEN ${total} ELSE CAST(ROUND(1.0 * ${total} * (${upTo}) / (${weight})) AS BIGINT) END`
/** Gross centavos of line `l` and of its extras, the weights of the split. A courtesy (`free`) weighs nothing, like in the sale total. */
const lineGross = (p: SalePartitionTables): string => `
            CASE WHEN l."free" = 1 THEN 0 ELSE ${minorOf('l."unitPrice" * l."quantity"')} END AS "own",
            CASE WHEN l."free" = 1 THEN 0 ELSE
              (SELECT COALESCE(SUM(${minorOf('x."unitPrice" * x."quantity"')}), 0) FROM ${p.extra} x WHERE x."lineNo" = l."lineNo") END AS "extras"`

/** What a line is worth: `NET` as charged (tax included, = net sales); `MERCHANDISE` without tax (= ledger 4135/4175). */
type LineValue = 'NET' | 'MERCHANDISE'

/**
 * Sold lines of the period in partition `p` with their net in centavos (`total`), as the body of a CTE list ending in `n`.
 * The fiscal snapshot of the line already covers product + extras after discounts. Lines without it (store that does not
 * handle taxes, sales before the snapshot) share what is left of the sale net in proportion to their gross.
 */
const soldLines = (t: string, m: ReportSqlModels, p: SalePartitionTables, value: LineValue): string => `
        WITH s AS (
          SELECT i."saleNo" AS "saleNo", ${ORIGINAL_MINOR_SQL} AS "netMinor"
          ${salesOfPeriod(t, m, p, `INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"`)}
        ),
        g AS (
          SELECT s."saleNo" AS "saleNo", s."netMinor" AS "netMinor", l."lineNo" AS "lineNo", l."productId" AS "productId", l."name" AS "name", l."quantity" AS "quantity",
            CASE WHEN l."taxBase" IS NULL THEN NULL ELSE ${minorOf('l."taxBase"')} + ${minorOf('l."taxAmount"')} END AS "charged",
            ${minorOf('l."taxBase"')} AS "base",${lineGross(p)}
          FROM s INNER JOIN ${p.line} l ON l."saleNo" = s."saleNo"
        ),
        w AS (
          SELECT g."lineNo", g."productId", g."name", g."quantity", g."charged", g."base", g."own", g."extras",
            g."netMinor" - SUM(COALESCE(g."charged", 0)) OVER (PARTITION BY g."saleNo") AS "rest",
            SUM(CASE WHEN g."charged" IS NULL THEN g."own" + g."extras" ELSE 0 END) OVER (PARTITION BY g."saleNo") AS "open",
            SUM(CASE WHEN g."charged" IS NULL THEN g."own" + g."extras" ELSE 0 END) OVER (PARTITION BY g."saleNo" ORDER BY g."lineNo") AS "upTo"
          FROM g
        ),
        n AS (
          SELECT w."lineNo" AS "part", w."lineNo", w."productId", w."name", w."quantity" AS "units", 1 AS "sign", w."quantity" AS "soldUnits", w."own", w."extras",
            CASE WHEN w."charged" IS NOT NULL THEN ${value === 'NET' ? 'w."charged"' : 'w."base"'}
              ELSE ${netPart('w."rest"', 'w."upTo"', 'w."open"')} - ${netPart('w."rest"', 'w."upTo" - w."own" - w."extras"', 'w."open"')} END AS "total"
          FROM w
        )`
/** Lines refunded in the period, negative, with the same shape as `soldLines` (one `part` per refunded item). */
const refundedLines = (t: string, m: ReportSqlModels, p: SalePartitionTables, value: LineValue): string => `
        WITH n AS (
          SELECT ri."id" AS "part", l."lineNo" AS "lineNo", l."productId" AS "productId", l."name" AS "name", ri."quantity" AS "units", -1 AS "sign", l."quantity" AS "soldUnits",${lineGross(p)},
            -${value === 'NET' ? 'ri."amountMinor"' : 'COALESCE(ri."taxBaseMinor", ri."amountMinor")'} AS "total"
          ${refundsOfPeriod(t, m, p)}
          INNER JOIN "${t}.sale_refund_items" ri ON ri."refundId" = r."id"
          INNER JOIN ${p.line} l ON l."lineId" = ri."shoppingCartId"
          WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
            AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
        )`
/** Product rows of the lines `n`: units and the product's part of the net. */
const PRODUCT_PARTS = `
        SELECT n."productId" AS "unitId", COALESCE(n."name", 'Producto') AS "product", '' AS "parent", n."sign" * n."units" AS "units",
          ${netPart('n."total"', 'n."own"', 'n."own" + n."extras"')} AS "total"
        FROM n`
/** Extra rows of the lines `n`: units (a refund returns them in proportion to its line) and their part of the net, after the product's. */
const extraParts = (p: SalePartitionTables): string => `
        SELECT q."extraId" AS "unitId", COALESCE(q."extraName", 'Complemento') AS "product", COALESCE(q."name", '') AS "parent",
          CASE WHEN q."sign" = 1 THEN q."extraUnits" ELSE -(1.0 * q."extraUnits" * q."units" / q."soldUnits") END AS "units",
          ${netPart('q."total"', 'q."own" + q."upTo"', 'q."own" + q."extras"')}
            - ${netPart('q."total"', 'q."own" + q."upTo" - q."gross"', 'q."own" + q."extras"')} AS "total"
        FROM (
          SELECT e."extraId" AS "extraId", e."name" AS "extraName", e."quantity" AS "extraUnits", n."name", n."units", n."sign", n."soldUnits", n."own", n."extras", n."total",
            CASE WHEN n."extras" = 0 THEN 0 ELSE ${minorOf('e."unitPrice" * e."quantity"')} END AS "gross",
            SUM(CASE WHEN n."extras" = 0 THEN 0 ELSE ${minorOf('e."unitPrice" * e."quantity"')} END) OVER (PARTITION BY n."part" ORDER BY e."extraNo") AS "upTo"
          FROM n INNER JOIN ${p.extra} e ON e."lineNo" = n."lineNo"
        ) q`
const PART_COLUMNS = 'unitId,product,parent,units,total'
/** Net product or extra parts of the period: sold lines (by partition of the sale) plus refunded ones, in centavos. */
const netParts = (t: string, m: ReportSqlModels, value: LineValue, parts: (p: SalePartitionTables) => string): string => `
        ${unionPerPartition(m.parts, p => `${soldLines(t, m, p, value)}${parts(p)}`, none(PART_COLUMNS))}
        UNION ALL
        ${unionPerPartition(m.refundParts, p => `${refundedLines(t, m, p, value)}${parts(p)}`, none(PART_COLUMNS))}`
const none = (columns: string): string => `SELECT ${columns.split(',').map(c => `NULL AS "${c}"`).join(', ')} WHERE 1 = 0`

/**
 * Builders for the report SQL statements. Centralized here (pure strings) so
 * the ReportDataService and the integration tests use the EXACT same SQL,
 * preventing drift between what is tested and what runs in production.
 *
 * `t` is the schema-qualified prefix (e.g. `public` or `tenant_<id>`). The
 * active-state (1) rule is applied ONLY to current-inventory reports, never to
 * historical sales reports.
 */
export const reportSql = {
  /** CURRENT inventory: active products + active extras, both managing stock. */
  inventoryCurrentProducts: (t: string, m: ReportSqlModels): string => `
      SELECT "pCode" AS "code", "pName" AS "name", "stock" AS "stock", "ProPrice" AS "price",
             "minStock" AS "minStock", "maxStock" AS "maxStock"
      FROM "${t}.${m.PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "pState" = :active
      ORDER BY "pName" ASC;
      `,
  inventoryCurrentExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "exPid" AS "code", "extraName" AS "name", "stock" AS "stock", "extraPrice" AS "price"
      FROM "${t}.${m.EXTRA_PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "exState" = :active
        AND ${ownerProductActiveSql(`"${t}.${m.PRODUCT_MODEL}"`)}
      ORDER BY "extraName" ASC;
      `,
  /**
   * Existencias que conservan productos y complementos fuera del catálogo (desactivados o archivados): no se venden,
   * pero siguen siendo inventario del negocio hasta darlas de baja.
   */
  inventoryInactiveProducts: (t: string, m: ReportSqlModels): string => `
      SELECT "pCode" AS "code", "pName" AS "name", "stock" AS "stock", "ProPrice" AS "price"
      FROM "${t}.${m.PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "pState" <> :active AND "stock" > 0
      ORDER BY "pName" ASC;
      `,
  inventoryInactiveExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "exPid" AS "code", "extraName" AS "name", "stock" AS "stock", "extraPrice" AS "price"
      FROM "${t}.${m.EXTRA_PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "stock" > 0
        AND ("exState" <> :active OR NOT (${ownerProductActiveSql(`"${t}.${m.PRODUCT_MODEL}"`)}))
      ORDER BY "extraName" ASC;
      `,
  /** CATALOG: all products / all extras (active and inactive, flagged). */
  catalogProducts: (t: string, m: ReportSqlModels): string => `
      SELECT "pCode" AS "code", "pName" AS "name", "ProPrice" AS "price",
             "vat" AS "vat", "stock" AS "stock", "manageStock" AS "manageStock", "pState" AS "pState",
             "minStock" AS "minStock", "maxStock" AS "maxStock"
      FROM "${t}.${m.PRODUCT_MODEL}"
      ORDER BY "pName" ASC;
      `,
  catalogExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "exPid" AS "code", "extraName" AS "name", "extraPrice" AS "price",
             "stock" AS "stock", "manageStock" AS "manageStock",
             -- Activo = el extra Y su producto dueño: un extra de un producto desactivado no está disponible.
             (CASE WHEN "exState" = 1 AND ${ownerProductActiveSql(`"${t}.${m.PRODUCT_MODEL}"`)} THEN 1 ELSE 0 END) AS "exState"
      FROM "${t}.${m.EXTRA_PRODUCT_MODEL}"
      ORDER BY "extraName" ASC;
      `,
  /**
   * LOW STOCK: active products / active extras, managing stock, at/under their
   * effective minimum: the product's own minStock (> 0) or the store threshold
   * (StoreSettings.lowStockThreshold). Extras have no minStock: store threshold.
   */
  lowStockProducts: (t: string, m: ReportSqlModels): string => `
      SELECT "pCode" AS "code", "pName" AS "name", "stock" AS "stock",
             "minStock" AS "minStock", "maxStock" AS "maxStock"
      FROM "${t}.${m.PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "pState" = :active
        AND "stock" <= COALESCE(NULLIF("minStock", 0), :threshold)
      ORDER BY "stock" ASC;
      `,
  lowStockExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "exPid" AS "code", "extraName" AS "name", "stock" AS "stock"
      FROM "${t}.${m.EXTRA_PRODUCT_MODEL}"
      WHERE "manageStock" = true AND "exState" = :active AND "stock" <= :threshold
        AND ${ownerProductActiveSql(`"${t}.${m.PRODUCT_MODEL}"`)}
      ORDER BY "stock" ASC;
      `,
  /**
   * HISTORICAL sales by base product (no current-state filter): net amount charged (discounts applied, tax
   * included), minus the lines refunded in the period (confirmed in [:refundStart, :refundEnd)). Together with
   * `salesByProductExtras` the rows add up exactly to the net sales of the period.
   */
  salesByProductBase: (t: string, m: ReportSqlModels): string => `
      SELECT "product", SUM("units") AS "units", SUM("total") / 100.0 AS "total"
      FROM (${netParts(t, m, 'NET', () => PRODUCT_PARTS)}
      ) lines
      GROUP BY "product"
      ORDER BY "units" DESC;
      `,
  /**
   * F12: ingreso neto por producto del catálogo para el margen: base sin impuesto y después de descuentos, igual que el
   * libro (4135/4175). Con `marginRevenueExtras` suma exactamente la mercancía del libro.
   */
  marginRevenueBase: (t: string, m: ReportSqlModels): string => `
      SELECT "unitId", MAX("product") AS "product", SUM("units") AS "units", SUM(CASE WHEN "units" > 0 THEN "units" ELSE 0 END) AS "soldUnits",
        SUM("total") / 100.0 AS "total"
      FROM (${netParts(t, m, 'MERCHANDISE', () => PRODUCT_PARTS)}
      ) lines
      GROUP BY "unitId";
      `,
  /** F12: ingreso neto por complemento del catálogo (mismo reparto que `marginRevenueBase`). */
  marginRevenueExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "unitId", MAX("product") AS "product", SUM("units") AS "units", SUM(CASE WHEN "units" > 0 THEN "units" ELSE 0 END) AS "soldUnits",
        SUM("total") / 100.0 AS "total"
      FROM (${netParts(t, m, 'MERCHANDISE', extraParts)}
      ) lines
      GROUP BY "unitId";
      `,
  /** HISTORICAL sales by sold extra (independent rows, no current-state filter), same split as `salesByProductBase`. */
  salesByProductExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "product", "parent", SUM("units") AS "units", SUM("total") / 100.0 AS "total"
      FROM (${netParts(t, m, 'NET', extraParts)}
      ) lines
      GROUP BY "product", "parent"
      ORDER BY "units" DESC;
      `,
  /** Medio de la venta `o` (con `pm` unido); en un pago mixto, todos los medios cobrados en su orden. */
  saleMethodLabel: (t: string): string => `CASE
          WHEN (SELECT COUNT(*) FROM "${t}.sale_payments" c WHERE c."saleId" = o."saleId" AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED') > 1
          THEN (SELECT GROUP_CONCAT(n."name", ' + ') FROM (SELECT c."methodNameSnapshot" AS "name" FROM "${t}.sale_payments" c
            WHERE c."saleId" = o."saleId" AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED' ORDER BY c."paymentKind" <> 'CASH', c."id") n)
          ELSE pm."name" END`,
  /** Un pago mixto aparece al filtrar por cualquiera de sus medios. */
  saleMethodFilter: (t: string): string => `AND (o."payId" IN (:paymentIds) OR EXISTS (SELECT 1 FROM "${t}.sale_payments" c
          WHERE c."saleId" = o."saleId" AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED' AND c."payId" IN (:paymentIds)))`,
  /**
   * R3.06: completed refunds of concluded sales confirmed in [:refundStart, :refundEnd),
   * as negative detail rows (same population as "Devoluciones del periodo").
   * The payment method (shown and filtered) is the one the money went back through, or the sale's.
   */
  salesDetailRefunds: (t: string, m: ReportSqlModels, filtered = false): string => `
      ${unionPerPartition(m.refundParts, p => `
      SELECT
        s."pCodeRef" AS "code",
        r."confirmedAt" AS "date",
        r."amountMinor" AS "refundMinor",
        CASE WHEN ${isCorrectionRefundSql(`"${t}.sale_corrections"`, 'r."id"')} THEN 1 ELSE 0 END AS "correction",
        COALESCE((SELECT CASE WHEN COUNT(*) > 1 THEN GROUP_CONCAT(n."name", ' + ') END FROM (SELECT lp."methodNameSnapshot" AS "name"
          FROM "${t}.sale_refund_legs" l INNER JOIN "${t}.sale_payments" lp ON lp."id" = l."originalPaymentId"
          WHERE l."refundId" = r."id" ORDER BY lp."paymentKind" <> 'CASH', lp."id") n), rp."methodNameSnapshot", pm."name") AS "paymentMethod",
        s."channel" AS "channel"
      ${refundsOfPeriod(t, m, p)}
      INNER JOIN ${p.sale} s ON s."saleNo" = o."saleNo"
      LEFT JOIN "${t}.sale_payments" rp ON rp."id" = r."paymentId"
      LEFT JOIN "${t}.${m.PAYMENT_METHOD_MODEL}" pm ON s."payId" = pm."payId"
      WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
        ${filtered ? `AND (COALESCE(rp."payId", s."payId") IN (:paymentIds) OR EXISTS (SELECT 1 FROM "${t}.sale_refund_legs" l
          INNER JOIN "${t}.sale_payments" lp ON lp."id" = l."originalPaymentId" WHERE l."refundId" = r."id" AND lp."payId" IN (:paymentIds)))` : ''}`, none('code,date,refundMinor,correction,paymentMethod,channel'))};
      `,
  /**
   * Paid sales cancelled in [:refundStart, :refundEnd): their status stays concluded, so they are found through the
   * cancellation's refund, on its confirmation date. One row per refund ("refundId" is unique in the operations).
   */
  salesCancelledPaid: (t: string, m: ReportSqlModels): string => `
      ${unionPerPartition(m.refundParts, p => `
      SELECT s."pCodeRef" AS "code", r."confirmedAt" AS "date", COALESCE(s."totalProductsPrice", 0) AS "total"
      ${refundsOfPeriod(t, m, p)}
      INNER JOIN "${t}.sale_cancellation_operations" co ON co."refundId" = r."id" AND co."kind" = 'PAID_REFUND'
      INNER JOIN ${p.sale} s ON s."saleNo" = o."saleNo"
      WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd`, none('code,date,total'))};
      `,
  /**
   * R3.06 + R3.08: revenue events of the period (sales by createdAt, refunds by
   * confirmedAt). With `dayOf` (fixed-offset zones) the civil day is computed and
   * grouped in SQL; without it the raw events are returned to be grouped in code
   * (DST zones). `original` is the sale amount in centavos (ORIGINAL_MINOR_SQL).
   */
  salesByDay: (t: string, m: ReportSqlModels, original: string, dayOf?: (column: string) => string): string => {
    const at = (column: string): string => dayOf ? dayOf(column) : column
    const events = `
        ${unionPerPartition(m.parts, p => `
        SELECT ${at(saleTimestampSql('o."createdAtMs"'))} AS "at", 1 AS "orders", ${original} AS "saleMinor", 0 AS "refundMinor"
        ${salesOfPeriod(t, m, p, `INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"`)}`, none('at,orders,saleMinor,refundMinor'))}
        UNION ALL
        -- The replaced version of a corrected sale leaves the sales of the day; it is not a refund.
        SELECT ${at('r."confirmedAt"')} AS "at", CASE WHEN k."refundId" IS NULL THEN 0 ELSE -1 END AS "orders",
          CASE WHEN k."refundId" IS NULL THEN 0 ELSE -r."amountMinor" END AS "saleMinor",
          CASE WHEN k."refundId" IS NULL THEN r."amountMinor" ELSE 0 END AS "refundMinor"
        FROM "${t}.sale_refunds" r
        LEFT JOIN "${t}.sale_corrections" k ON k."refundId" = r."id" AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED'
        INNER JOIN "${t}.sale_index" o ON o."saleId" = r."saleId"
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
          AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd`

    return dayOf
      ? `SELECT "at", SUM("orders") AS "orders", SUM("saleMinor") AS "saleMinor", SUM("refundMinor") AS "refundMinor"
         FROM (${events}) ev GROUP BY "at" ORDER BY "at";`
      : `${events};`
  },
  /**
   * R3.07 (RPT-8): money per payment method from `sale_payments` (CONFIRMED
   * only, collections minus refunds, by confirmedAt), so a split payment is
   * attributed to each method and never duplicated. Only payments of concluded
   * sales count (same rule as sales.detail): a voided sale's collection is out
   * even without a REFUND row. Amounts are the APPLIED ones (what the sale
   * consumed, = net sales); the cash rounding (settlement − applied, signed:
   * collection +, refund −) goes in its own column. Concluded sales by createdAt
   * without any sale_payment (legacy) fall back to the header: ORIGINAL_MINOR
   * through `o.payId`.
   */
  salesByPaymentMethod: (t: string, m: ReportSqlModels, original: string): string => `
      SELECT
        MAX(ev."paymentMethod") AS "paymentMethod",
        SUM(ev."orders") AS "orders",
        SUM(ev."collectedMinor") AS "collectedMinor",
        SUM(ev."refundedMinor") AS "refundedMinor",
        SUM(ev."roundingMinor") AS "roundingMinor"
      FROM (
        -- Each branch aggregates by method first. A sale is counted once: the legacy branch only
        -- takes sales without any sale_payment and each partition holds its own sales, so the
        -- distinct sales of the branches never overlap and their counts add up.
        SELECT p."payId" AS "payId", MAX(p."methodNameSnapshot") AS "paymentMethod",
               -- One confirmed collection per sale and method (unique index sale_payments_one_collection_per_method).
               -- The money of a version replaced by a correction leaves «collected»: it was not returned to the customer.
               SUM(CASE WHEN p."direction" = 'COLLECTION' THEN 1 WHEN k."refundId" IS NOT NULL THEN -1 ELSE 0 END) AS "orders",
               SUM(CASE WHEN p."direction" = 'COLLECTION' THEN p."amountAppliedMinor" WHEN k."refundId" IS NOT NULL THEN -p."amountAppliedMinor" ELSE 0 END) AS "collectedMinor",
               SUM(CASE WHEN p."direction" = 'REFUND' AND k."refundId" IS NULL THEN p."amountAppliedMinor" ELSE 0 END) AS "refundedMinor",
               SUM(CASE WHEN p."direction" = 'REFUND' THEN p."amountAppliedMinor" - p."settlementAmountMinor"
                    ELSE p."settlementAmountMinor" - p."amountAppliedMinor" END) AS "roundingMinor"
        FROM "${t}.sale_payments" p
        INNER JOIN "${t}.sale_index" o ON o."saleId" = p."saleId"
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        LEFT JOIN "${t}.sale_refunds" cr ON p."direction" = 'REFUND' AND cr."paymentId" = p."id"
        LEFT JOIN "${t}.sale_corrections" k ON k."refundId" = cr."id" AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED'
        WHERE p."status" = 'CONFIRMED' AND ty."state" = :concluded
          AND p."confirmedAt" >= :refundStart AND p."confirmedAt" < :refundEnd
        GROUP BY p."payId"
        UNION ALL
        ${unionPerPartition(m.parts, p => `
        SELECT CAST(o."payId" AS VARCHAR(36)) AS "payId", MAX(pm."name") AS "paymentMethod", COUNT(*) AS "orders",
               SUM(${original}) AS "collectedMinor", 0 AS "refundedMinor", 0 AS "roundingMinor"
        ${salesOfPeriod(t, m, p, `INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
        LEFT JOIN "${t}.${m.PAYMENT_METHOD_MODEL}" pm ON o."payId" = pm."payId"`)}
          AND NOT EXISTS (SELECT 1 FROM "${t}.sale_payments" sp WHERE sp."saleId" = o."saleId")
        GROUP BY o."payId"`,
        none('payId,paymentMethod,orders,collectedMinor,refundedMinor,roundingMinor'))}
      ) ev
      GROUP BY ev."payId";
      `,
  /**
   * R3.08 (RPT-10) drill-down of the tax report: per sale (by createdAt) and per
   * refund (by confirmedAt), base and tax by rate, with the ids needed to reach
   * the journal entry. Same population and filters as taxReport.
   */
  taxDetailSales: (t: string, m: ReportSqlModels, codeClause = ''): string => `
      ${unionPerPartition(m.parts, p => `
      SELECT o."saleId" AS "saleId", o."pCodeRef" AS "code", ${saleTimestampSql('o."createdAtMs"')} AS "date",
             x."taxCode" AS "taxCode", x."rate" AS "rate",
             SUM(x."base") AS "base", SUM(x."tax") AS "tax"
      ${salesOfPeriod(t, m, p, `INNER JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
        INNER JOIN ${p.tax} x ON x."saleNo" = o."saleNo"`)}
        ${codeClause.replace(/@/g, 'x')}
      GROUP BY o."saleId", o."pCodeRef", o."createdAtMs", x."taxCode", x."rate"`, none('saleId,code,date,taxCode,rate,base,tax'))};
      `,
  taxDetailRefunds: (t: string, m: ReportSqlModels, codeClause = ''): string => `
      SELECT r."saleId" AS "saleId", r."paymentId" AS "paymentId", o."pCodeRef" AS "code", r."confirmedAt" AS "date",
             i."taxCode" AS "taxCode", i."taxRate" AS "rate",
             SUM(i."taxBaseMinor") AS "baseMinor", SUM(i."taxAmountMinor") AS "taxMinor"
      FROM "${t}.sale_refunds" r
      INNER JOIN "${t}.sale_refund_items" i ON i."refundId" = r."id" AND i."idStore" = r."idStore"
      INNER JOIN "${t}.sale_index" o ON o."saleId" = r."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE r."idStore" = :idStore AND r."status" = 'COMPLETED' AND r."taxEngineVersion" >= 1
        AND ty."state" = :concluded
        AND i."taxCode" IS NOT NULL
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
        ${codeClause.replace(/@/g, 'i')}
      GROUP BY r."id", r."saleId", r."paymentId", o."pCodeRef", r."confirmedAt", i."taxCode", i."taxRate";
      `
}

/**
 * One revenue event to bucket by civil day (R3.06): a concluded sale at its
 * `createdAt` (orders = 1, saleMinor = original amount) or a completed refund
 * at its `confirmedAt` (orders = 0, refundMinor = refunded amount). Exact
 * integer centavos, same rule as "Ventas netas" (sales-indicators).
 */
export interface SalesDayEventRow {
  at: string | Date
  orders: number | string | null
  saleMinor: number | string | null
  refundMinor: number | string | null
}

/** Daily sales row keyed by the civil day of the business timezone. */
export interface SalesByDayRow {
  [key: string]: string | number
  day: string
  orders: number
  refunds: number
  total: number
}

const toMinor = (value: number | string | null | undefined): bigint => BigInt(String(value ?? 0).split('.')[0] || '0')

/** Integer centavos → pesos (exact for every amount below 2^53 centavos). */
export const minorToNumber = (minor: bigint): number => Number(minor) / 100

/** Day aggregate (already grouped in SQL or in code) → report row; total = sales − refunds. */
export const toSalesByDayRow = (day: string, orders: bigint, saleMinor: bigint, refundMinor: bigint): SalesByDayRow =>
  ({ day, orders: Number(orders), refunds: minorToNumber(refundMinor), total: minorToNumber(saleMinor - refundMinor) })

/**
 * Groups revenue events by the civil day of `timezone` (RPT-5/RPT-6) in code.
 * Only used for zones WITH daylight saving time (see {@link fixedUtcOffsetMinutes}):
 * a fixed SQL offset would put the hours around the transition on the wrong day.
 */
export const groupSalesByCivilDay = (rows: SalesDayEventRow[], timezone: string): SalesByDayRow[] => {
  const buckets = new Map<string, { orders: bigint, sale: bigint, refund: bigint }>()

  for (const row of rows) {
    const day = getBucketKey(row.at, 'day', timezone)

    if (!day) continue
    const bucket = buckets.get(day) ?? { orders: 0n, sale: 0n, refund: 0n }

    bucket.orders += toMinor(row.orders)
    bucket.sale += toMinor(row.saleMinor)
    bucket.refund += toMinor(row.refundMinor)
    buckets.set(day, bucket)
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, b]) => toSalesByDayRow(day, b.orders, b.sale, b.refund))
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * R3.08 (RPT-9): UTC offset in minutes of `timezone` when it is constant over
 * [startIso, endIso] (zones without DST, e.g. America/Bogota = −300), or null
 * when it changes. Sampled weekly plus both ends: a DST period shorter than a
 * week does not exist in the IANA database.
 */
export const fixedUtcOffsetMinutes = (timezone: string, startIso: string, endIso: string): number | null => {
  const start = DateTime.fromISO(startIso, { zone: 'utc' })
  const end = DateTime.fromISO(endIso, { zone: 'utc' })

  if (!start.isValid || !end.isValid) return null
  const zoned = start.setZone(timezone)

  if (!zoned.isValid) return null
  const offset = zoned.offset

  for (let ms = start.toMillis() + WEEK_MS; ms < end.toMillis(); ms += WEEK_MS) {
    if (DateTime.fromMillis(ms, { zone: timezone }).offset !== offset) return null
  }

  return end.setZone(timezone).offset === offset ? offset : null
}

/**
 * SQL for the civil day (YYYY-MM-DD) of a UTC instant column shifted by a FIXED
 * offset. Reads both stored shapes (`2026-11-30 23:30:00.000 +00:00` and
 * `2026-11-30T23:30:00.000Z`) on SQLite and TIMESTAMPTZ on Postgres.
 */
export const civilDaySql = (column: string, dialect: string, offsetMinutes: number): string => {
  const minutes = Math.trunc(offsetMinutes)

  return dialect === 'postgres'
    ? `TO_CHAR((${column} AT TIME ZONE 'UTC') + (${minutes} * INTERVAL '1 minute'), 'YYYY-MM-DD')`
    : `SUBSTR(DATETIME(SUBSTR(${column}, 1, 19), '${minutes >= 0 ? '+' : ''}${minutes} minutes'), 1, 10)`
}

/** Per-account totals of the journal in a period (shape of accounting `trialBalance` rows). */
export interface LedgerAccountTotals {
  code: string
  type: string
  /** Exact decimal strings with two decimals ("12345.67"). */
  debit: string
  credit: string
}

/** Income statement in exact centavos (R3.04, ACC-4). Signs: every amount is positive except the profits. */
export interface ProfitAndLoss {
  /** Accounts mapped to SALES_REVENUE or DELIVERY_REVENUE (credit − debit). */
  operatingRevenueMinor: bigint
  /** Accounts mapped to SALES_RETURNS, subtracted (debit − credit). */
  salesReturnsMinor: bigint
  netRevenueMinor: bigint
  /** COST accounts (group 6). 0 when no cost was recorded. */
  costOfSalesMinor: bigint
  costRecorded: boolean
  grossProfitMinor: bigint
  /** EXPENSE accounts (group 5), 5395 rounding included. */
  expensesMinor: bigint
  /** Costo de lo preparado que se restó de los gastos al entrar al inventario (ya incluido en `expensesMinor`). */
  productionTransferMinor: bigint
  operatingProfitMinor: bigint
  /** INCOME accounts not mapped to an operating revenue concept (e.g. 4295). */
  otherIncomeMinor: bigint
  netProfitMinor: bigint
  /** Gross margin in basis points (8324 = 83.24 %); null while there is no cost (R7.04) or no revenue. */
  grossMarginBasisPoints: bigint | null
  /**
   * H10 (RT-02-01): por qué el resultado no es una utilidad definitiva (vacío = completo). Mientras falte
   * el costo de ventas, los totales se rotulan en neutro (PL_NEUTRAL_LABELS), nunca como "Utilidad".
   */
  incompleteReasons: string[]
}

/** H10: motivo de un P&G incompleto: hubo ventas en el periodo y ninguna tiene costo registrado (R7.04). */
export const PL_REASON_NO_COST = 'sin costo de ventas'
/** Hay costo de ventas, pero parte de las unidades vendidas no lo tiene: el costo está subestimado. */
export const PL_REASON_UNCOSTED = 'unidades vendidas sin costo registrado'

/** H10: rótulos de los totales del P&G; mientras el resultado esté incompleto no se llaman "Utilidad". */
export const profitAndLossLabels = (complete: boolean): { gross: string, operating: string, net: string } => complete
  ? { gross: 'Utilidad bruta', operating: 'Utilidad operacional', net: 'Utilidad del periodo' }
  : {
      gross: 'Ingresos netos (sin costo de ventas)',
      operating: 'Ingresos operacionales menos gastos (sin costo de ventas)',
      net: 'Ingresos menos gastos registrados (sin costo de ventas)'
    }

/** "12345.67" / "-0.50" → centavos. Rejects anything that is not an exact two-decimal amount. */
export const decimalToMinor = (value: string): bigint => {
  const match = /^(-)?(\d+)\.(\d{2})$/.exec(String(value).trim())

  if (!match) throw new Error(`Monto contable inválido: ${value}`)
  const minor = BigInt(match[2]) * 100n + BigInt(match[3])

  return match[1] ? -minor : minor
}

/** a / b in basis points, rounded half away from zero. */
const basisPoints = (a: bigint, b: bigint): bigint => {
  const scaled = a * 10000n
  const q = scaled / b
  const r = scaled % b
  const abs = (x: bigint) => (x < 0n ? -x : x)

  if (abs(r) * 2n >= abs(b)) return q + ((scaled < 0n) !== (b < 0n) ? -1n : 1n)

  return q
}

/** Accounting concepts that place an INCOME account above the operating profit. */
export const PL_REVENUE_CONCEPTS = ['SALES_REVENUE', 'DELIVERY_REVENUE', 'SALES_RETURNS'] as const
export type PlRevenueConcept = typeof PL_REVENUE_CONCEPTS[number]
/** Contrapartida de lo preparado: es un crédito de gastos, no un ahorro; el P&G la muestra en su propia línea. */
export const PL_CONCEPTS = [...PL_REVENUE_CONCEPTS, 'PRODUCTION_TRANSFER'] as const
export type PlConcept = typeof PL_CONCEPTS[number]

/**
 * P&G from the journal grouped by account type (R3.04): only INCOME, COST and
 * EXPENSE accounts take part, so taxes payable (2408/2495) and tips (2380) are
 * never revenue. netProfit = Σ INCOME − Σ COST − Σ EXPENSE.
 *
 * INCOME is classified by the tenant's concept → account mapping, not by the
 * account code, so a remapped account keeps its meaning: SALES_REVENUE and
 * DELIVERY_REVENUE are operating revenue, SALES_RETURNS is contra-revenue, any
 * other INCOME is other income. PENDIENTE: la clasificación del domicilio
 * (DELIVERY_REVENUE) como ingreso operacional está pendiente de validación del contador.
 *
 * @param rows - Trial balance per account.
 * @param conceptByCode - Account code → revenue concept mapped to it in the tenant.
 */
export const buildProfitAndLoss = (
  rows: readonly LedgerAccountTotals[],
  conceptByCode: ReadonlyMap<string, PlConcept>,
  options: { uncostedUnits?: number } = {}
): ProfitAndLoss => {
  let operatingRevenue = 0n
  let salesReturns = 0n
  let otherIncome = 0n
  let cost = 0n
  let costRecorded = false
  let expenses = 0n
  let productionTransfer = 0n

  for (const row of rows) {
    const debit = decimalToMinor(row.debit)
    const credit = decimalToMinor(row.credit)

    if (row.type === 'INCOME') {
      const concept = conceptByCode.get(row.code)

      if (concept === 'SALES_RETURNS') salesReturns += debit - credit
      else if (concept === 'SALES_REVENUE' || concept === 'DELIVERY_REVENUE') operatingRevenue += credit - debit
      else otherIncome += credit - debit
    } else if (row.type === 'COST') {
      cost += debit - credit
      costRecorded = costRecorded || debit !== 0n || credit !== 0n
    } else if (row.type === 'EXPENSE') {
      expenses += debit - credit
      if (conceptByCode.get(row.code) === 'PRODUCTION_TRANSFER') productionTransfer += credit - debit
    }
  }
  const netRevenue = operatingRevenue - salesReturns
  const grossProfit = netRevenue - cost
  const operatingProfit = grossProfit - expenses
  // Sin ventas ni devoluciones no hay costo de ventas que esperar: un periodo vacío o solo con gastos es completo.
  const soldInPeriod = operatingRevenue !== 0n || salesReturns !== 0n
  const incompleteReasons = !soldInPeriod
    ? []
    : !costRecorded
        ? [PL_REASON_NO_COST]
        : (options.uncostedUnits ?? 0) > 0 ? [PL_REASON_UNCOSTED] : []

  return {
    operatingRevenueMinor: operatingRevenue,
    salesReturnsMinor: salesReturns,
    netRevenueMinor: netRevenue,
    costOfSalesMinor: cost,
    costRecorded,
    grossProfitMinor: grossProfit,
    expensesMinor: expenses,
    productionTransferMinor: productionTransfer,
    operatingProfitMinor: operatingProfit,
    otherIncomeMinor: otherIncome,
    netProfitMinor: operatingProfit + otherIncome,
    // Un margen con costo parcial sería mayor que el real: solo se informa con el costo completo. Con más devoluciones
    // que ventas tampoco: pérdida ÷ ingreso negativo daría un margen positivo.
    grossMarginBasisPoints: incompleteReasons.length === 0 && costRecorded && netRevenue > 0n ? basisPoints(grossProfit, netRevenue) : null,
    incompleteReasons
  }
}

export const PL_PRODUCTION_TRANSFER_LABEL = 'Costo trasladado a productos preparados'
/** Qué significa la línea y cuándo infla el resultado. */
export const PL_PRODUCTION_TRANSFER_NOTE = 'Al preparar productos, su costo pasa de los gastos al inventario. Si no registraste como gasto los insumos y la preparación, el resultado aparece más alto de lo real. [VALIDAR CONTADOR]'

/** Report rows of the P&G (financial.profit), in pesos; deductions shown negative. */
export const profitAndLossRows = (pl: ProfitAndLoss): Array<{ line: string, amount: number }> => {
  const label = profitAndLossLabels(pl.incompleteReasons.length === 0)
  const missingCost = pl.incompleteReasons.includes(PL_REASON_NO_COST)

  return [
    { line: 'Ingresos operacionales (ventas y domicilios)', amount: minorToNumber(pl.operatingRevenueMinor) },
    { line: 'Devoluciones en ventas', amount: minorToNumber(-pl.salesReturnsMinor) },
    { line: 'Ingresos operacionales netos', amount: minorToNumber(pl.netRevenueMinor) },
    { line: missingCost ? 'Costo de ventas (6) — sin costo registrado' : 'Costo de ventas (6)', amount: minorToNumber(-pl.costOfSalesMinor) },
    { line: label.gross, amount: minorToNumber(pl.grossProfitMinor) },
    { line: 'Gastos (5, incluye redondeo 5395)', amount: minorToNumber(-(pl.expensesMinor + pl.productionTransferMinor)) },
    ...(pl.productionTransferMinor === 0n ? [] : [{ line: PL_PRODUCTION_TRANSFER_LABEL, amount: minorToNumber(pl.productionTransferMinor) }]),
    { line: label.operating, amount: minorToNumber(pl.operatingProfitMinor) },
    { line: 'Otros ingresos', amount: minorToNumber(pl.otherIncomeMinor) },
    { line: label.net, amount: minorToNumber(pl.netProfitMinor) }
  ]
}

type UnitCostTotals = { costMinor: bigint, unknownQty: number, soldQty: number }

/**
 * Fila del margen por producto (F12): ingreso en pesos; costo en minor. `soldUnits`: vendidas del periodo sin restar
 * devoluciones; si superan las que tienen línea de costo (ventas anteriores a que toda venta la dejara), falta costo.
 */
export const productMarginRows = (
  revenue: ReadonlyArray<{ type: 'Producto' | 'Complemento', unitId: string, product: string, units: number, soldUnits: number, total: number }>,
  costs: ReadonlyMap<string, UnitCostTotals>
): Array<{ type: string, product: string, units: number, revenue: number, cost: number | null, margin: number | null, marginPct: string, costStatus: string }> =>
  revenue.map(row => {
    const unitCost = costs.get(`${row.type === 'Producto' ? 'PRODUCT' : 'EXTRA'}:${row.unitId}`)
    const incomplete = unitCost !== undefined && (unitCost.unknownQty > 0 || unitCost.soldQty < row.soldUnits)
    const known = unitCost && !incomplete ? unitCost : null
    const cost = known ? minorToNumber(known.costMinor) : null
    const margin = cost === null ? null : Math.round((row.total - cost) * 100) / 100
    const costStatus = !unitCost ? 'Sin control de costo' : incomplete ? 'Pendiente: costo incompleto' : 'Costeado'

    return {
      type: row.type, product: row.product, units: row.units, revenue: row.total, cost, margin,
      marginPct: margin === null || row.total === 0 ? '—' : `${(Math.round(margin / row.total * 10000) / 100).toFixed(2)} %`,
      costStatus
    }
  }).sort((a, b) => (b.margin ?? -Infinity) - (a.margin ?? -Infinity))
