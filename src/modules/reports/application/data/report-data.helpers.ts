/**
 * @file report-data.helpers.ts
 * @description Pure, dependency-free helpers for report data shaping. Kept
 * separate from `report-data.service.ts` so they can be unit-tested without
 * loading the Sequelize/DB layer.
 */

import { DateTime } from 'luxon'

import { getBucketKey } from '@shared/utils/period-range.utils'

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
 * - Base product revenue (`sc.priceProduct * cantProducts`) NEVER includes
 *   extras, so extra lines are purely additive and never duplicate income
 *   already counted on the parent product row.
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

  allRows.sort((a, b) => b.units - a.units)
  return limit ? allRows.slice(0, limit) : allRows
}

/**
 * Model/table names needed to build report SQL. Injected so the same SQL used
 * in production can be exercised verbatim by integration tests against a
 * controlled database.
 */
export interface ReportSqlModels {
  PRODUCT_MODEL: string
  PRODUCT_MODEL_SOLD: string
  EXTRA_PRODUCT_MODEL: string
  EXTRA_PRODUCT_MODEL_SOLD: string
  SHOPPING_CART_MODEL: string
  STATUS_ORDER_MODEL: string
  ORDER_STATUS_TYPE_MODEL: string
  PAYMENT_METHOD_MODEL: string
}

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
             "stock" AS "stock", "manageStock" AS "manageStock", "exState" AS "exState"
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
      ORDER BY "stock" ASC;
      `,
  /**
   * HISTORICAL sales by base product (no current-state filter), net of the lines
   * refunded in the period (refunds confirmed in [:refundStart, :refundEnd), at
   * the same list-price basis as the sale).
   */
  salesByProductBase: (t: string, m: ReportSqlModels): string => `
      SELECT "product", SUM("units") AS "units", SUM("total") AS "total"
      FROM (
        SELECT
          COALESCE(ps."pName", 'Producto') AS "product",
          sc."cantProducts" AS "units",
          sc."priceProduct" * sc."cantProducts" AS "total"
        FROM "${t}.${m.STATUS_ORDER_MODEL}" o
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        INNER JOIN "${t}.${m.SHOPPING_CART_MODEL}" sc ON sc."shoppingCartRefCode" = o."shoppingCartRefCode"
        LEFT JOIN "${t}.${m.PRODUCT_MODEL_SOLD}" ps ON ps."pId" = sc."pId"
        WHERE ty."state" = :concluded
          AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
        UNION ALL
        SELECT
          COALESCE(ps."pName", 'Producto') AS "product",
          -i."quantity" AS "units",
          -(sc."priceProduct" * i."quantity") AS "total"
        FROM "${t}.sale_refunds" r
        INNER JOIN "${t}.sale_refund_items" i ON i."refundId" = r."id"
        INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        INNER JOIN "${t}.${m.SHOPPING_CART_MODEL}" sc ON sc."shoppingCartId" = i."shoppingCartId"
        LEFT JOIN "${t}.${m.PRODUCT_MODEL_SOLD}" ps ON ps."pId" = sc."pId"
        WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
          AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
      ) lines
      GROUP BY "product"
      ORDER BY "units" DESC;
      `,
  /**
   * HISTORICAL sales by sold extra (independent lines, no current-state filter),
   * net of the extras returned with their line in the period: proportional to
   * the refunded units of the parent line (same rule as the refund engine).
   */
  salesByProductExtras: (t: string, m: ReportSqlModels): string => `
      SELECT "product", "parent", SUM("units") AS "units", SUM("total") AS "total"
      FROM (
        SELECT
          COALESCE(es."extraName", 'Complemento') AS "product",
          COALESCE(ps."pName", '') AS "parent",
          es."quantity" AS "units",
          es."extraPrice" * es."quantity" AS "total"
        FROM "${t}.${m.STATUS_ORDER_MODEL}" o
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        INNER JOIN "${t}.${m.EXTRA_PRODUCT_MODEL_SOLD}" es ON es."pCodeRef" = o."pCodeRef"
        LEFT JOIN "${t}.${m.PRODUCT_MODEL_SOLD}" ps ON ps."pId" = es."pId"
        WHERE ty."state" = :concluded
          AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
        UNION ALL
        SELECT
          COALESCE(es."extraName", 'Complemento') AS "product",
          COALESCE(ps."pName", '') AS "parent",
          -(1.0 * es."quantity" * i."quantity" / sc."cantProducts") AS "units",
          -(es."extraPrice" * es."quantity" * i."quantity" / (1.0 * sc."cantProducts")) AS "total"
        FROM "${t}.sale_refunds" r
        INNER JOIN "${t}.sale_refund_items" i ON i."refundId" = r."id"
        INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        INNER JOIN "${t}.${m.SHOPPING_CART_MODEL}" sc ON sc."shoppingCartId" = i."shoppingCartId"
        INNER JOIN "${t}.${m.EXTRA_PRODUCT_MODEL_SOLD}" es ON es."pId" = sc."pId" AND es."pCodeRef" = o."pCodeRef"
        LEFT JOIN "${t}.${m.PRODUCT_MODEL_SOLD}" ps ON ps."pId" = es."pId"
        WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded AND sc."cantProducts" > 0
          AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
      ) lines
      GROUP BY "product", "parent"
      ORDER BY "units" DESC;
      `,
  /**
   * R3.06: completed refunds of concluded sales confirmed in [:refundStart, :refundEnd),
   * as negative detail rows (same population as "Devoluciones del periodo").
   * The payment method (shown and filtered) is the one the money went back through, or the sale's.
   */
  salesDetailRefunds: (t: string, m: ReportSqlModels, payClause = ''): string => `
      SELECT
        o."pCodeRef" AS "code",
        r."confirmedAt" AS "date",
        r."amountMinor" AS "refundMinor",
        COALESCE(rp."methodNameSnapshot", pm."name") AS "paymentMethod",
        o."channel" AS "channel"
      FROM "${t}.sale_refunds" r
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      LEFT JOIN "${t}.sale_payments" rp ON rp."id" = r."paymentId"
      LEFT JOIN "${t}.${m.PAYMENT_METHOD_MODEL}" pm ON o."payId" = pm."payId"
      WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded
        AND r."confirmedAt" >= :refundStart AND r."confirmedAt" < :refundEnd
        ${payClause.replace('o."payId"', 'COALESCE(rp."payId", o."payId")')};
      `,
  /**
   * R3.06 + R3.08: revenue events of the period (sales by createdAt, refunds by
   * confirmedAt). With `dayOf` (fixed-offset zones) the civil day is computed and
   * grouped in SQL; without it the raw events are returned to be grouped in code
   * (DST zones). `original` is the sale amount in centavos (ORIGINAL_MINOR_SQL).
   */
  salesByDay: (t: string, m: ReportSqlModels, original: string, dayOf?: (column: string) => string): string => {
    const events = `
        SELECT ${dayOf ? dayOf('o."createdAt"') : 'o."createdAt"'} AS "at", 1 AS "orders",
               ${original} AS "saleMinor", 0 AS "refundMinor"
        FROM "${t}.${m.STATUS_ORDER_MODEL}" o
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        WHERE ty."state" = :concluded
          AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
        UNION ALL
        SELECT ${dayOf ? dayOf('r."confirmedAt"') : 'r."confirmedAt"'} AS "at", 0 AS "orders",
               0 AS "saleMinor", r."amountMinor" AS "refundMinor"
        FROM "${t}.sale_refunds" r
        INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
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
        COUNT(DISTINCT ev."saleId") AS "orders",
        SUM(ev."collectedMinor") AS "collectedMinor",
        SUM(ev."refundedMinor") AS "refundedMinor",
        SUM(ev."roundingMinor") AS "roundingMinor"
      FROM (
        SELECT p."payId" AS "payId", p."methodNameSnapshot" AS "paymentMethod",
               CASE WHEN p."direction" = 'COLLECTION' THEN p."saleId" END AS "saleId",
               CASE WHEN p."direction" = 'COLLECTION' THEN p."amountAppliedMinor" ELSE 0 END AS "collectedMinor",
               CASE WHEN p."direction" = 'REFUND' THEN p."amountAppliedMinor" ELSE 0 END AS "refundedMinor",
               CASE WHEN p."direction" = 'REFUND' THEN p."amountAppliedMinor" - p."settlementAmountMinor"
                    ELSE p."settlementAmountMinor" - p."amountAppliedMinor" END AS "roundingMinor"
        FROM "${t}.sale_payments" p
        INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = p."saleId"
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        WHERE p."status" = 'CONFIRMED' AND ty."state" = :concluded
          AND p."confirmedAt" >= :refundStart AND p."confirmedAt" < :refundEnd
        UNION ALL
        SELECT CAST(o."payId" AS VARCHAR(36)) AS "payId", pm."name" AS "paymentMethod",
               CAST(o."stPId" AS VARCHAR(36)) AS "saleId",
               ${original} AS "collectedMinor", 0 AS "refundedMinor", 0 AS "roundingMinor"
        FROM "${t}.${m.STATUS_ORDER_MODEL}" o
        INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
        LEFT JOIN "${t}.${m.PAYMENT_METHOD_MODEL}" pm ON o."payId" = pm."payId"
        WHERE ty."state" = :concluded
          AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
          AND NOT EXISTS (SELECT 1 FROM "${t}.sale_payments" sp WHERE sp."saleId" = o."stPId")
      ) ev
      GROUP BY ev."payId";
      `,
  /**
   * R3.08 (RPT-10) drill-down of the tax report: per sale (by createdAt) and per
   * refund (by confirmedAt), base and tax by rate, with the ids needed to reach
   * the journal entry. Same population and filters as taxReport.
   */
  taxDetailSales: (t: string, m: ReportSqlModels, codeClause = ''): string => `
      SELECT o."stPId" AS "saleId", o."pCodeRef" AS "code", o."createdAt" AS "date",
             stl."taxCode" AS "taxCode", stl."rate" AS "rate",
             SUM(stl."base") AS "base", SUM(stl."tax") AS "tax"
      FROM "${t}.sale_tax_lines" stl
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = stl."saleId"
      INNER JOIN "${t}.${m.ORDER_STATUS_TYPE_MODEL}" ty ON o."idStatus" = ty."idStatus"
      WHERE stl."idStore" = :idStore AND ty."state" = :concluded
        AND o."createdAt" >= :startAt AND o."createdAt" < :endAt
        ${codeClause.replace(/@/g, 'stl')}
      GROUP BY o."stPId", o."pCodeRef", o."createdAt", stl."taxCode", stl."rate";
      `,
  taxDetailRefunds: (t: string, m: ReportSqlModels, codeClause = ''): string => `
      SELECT r."saleId" AS "saleId", r."paymentId" AS "paymentId", o."pCodeRef" AS "code", r."confirmedAt" AS "date",
             i."taxCode" AS "taxCode", i."taxRate" AS "rate",
             SUM(i."taxBaseMinor") AS "baseMinor", SUM(i."taxAmountMinor") AS "taxMinor"
      FROM "${t}.sale_refunds" r
      INNER JOIN "${t}.sale_refund_items" i ON i."refundId" = r."id" AND i."idStore" = r."idStore"
      INNER JOIN "${t}.${m.STATUS_ORDER_MODEL}" o ON o."stPId" = r."saleId"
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

/** H10: motivo de un P&G incompleto mientras no exista costo de ventas registrado (R7.04). */
export const PL_REASON_NO_COST = 'sin costo de ventas'

/** H10: rótulos de los totales del P&G; sin costo registrado no se llaman "Utilidad". */
export const profitAndLossLabels = (costRecorded: boolean): { gross: string, operating: string, net: string } => costRecorded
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
  conceptByCode: ReadonlyMap<string, PlRevenueConcept>
): ProfitAndLoss => {
  let operatingRevenue = 0n
  let salesReturns = 0n
  let otherIncome = 0n
  let cost = 0n
  let costRecorded = false
  let expenses = 0n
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
    }
  }
  const netRevenue = operatingRevenue - salesReturns
  const grossProfit = netRevenue - cost
  const operatingProfit = grossProfit - expenses
  return {
    operatingRevenueMinor: operatingRevenue,
    salesReturnsMinor: salesReturns,
    netRevenueMinor: netRevenue,
    costOfSalesMinor: cost,
    costRecorded,
    grossProfitMinor: grossProfit,
    expensesMinor: expenses,
    operatingProfitMinor: operatingProfit,
    otherIncomeMinor: otherIncome,
    netProfitMinor: operatingProfit + otherIncome,
    grossMarginBasisPoints: costRecorded && netRevenue !== 0n ? basisPoints(grossProfit, netRevenue) : null,
    incompleteReasons: costRecorded ? [] : [PL_REASON_NO_COST]
  }
}

/** Report rows of the P&G (financial.profit), in pesos; deductions shown negative. */
export const profitAndLossRows = (pl: ProfitAndLoss): Array<{ line: string, amount: number }> => {
  const label = profitAndLossLabels(pl.costRecorded)
  return [
    { line: 'Ingresos operacionales (ventas y domicilios)', amount: minorToNumber(pl.operatingRevenueMinor) },
    { line: 'Devoluciones en ventas', amount: minorToNumber(-pl.salesReturnsMinor) },
    { line: 'Ingresos operacionales netos', amount: minorToNumber(pl.netRevenueMinor) },
    { line: pl.costRecorded ? 'Costo de ventas (6)' : 'Costo de ventas (6) — sin costo registrado', amount: minorToNumber(-pl.costOfSalesMinor) },
    { line: label.gross, amount: minorToNumber(pl.grossProfitMinor) },
    { line: 'Gastos (5, incluye redondeo 5395)', amount: minorToNumber(-pl.expensesMinor) },
    { line: label.operating, amount: minorToNumber(pl.operatingProfitMinor) },
    { line: 'Otros ingresos', amount: minorToNumber(pl.otherIncomeMinor) },
    { line: label.net, amount: minorToNumber(pl.netProfitMinor) }
  ]
}
