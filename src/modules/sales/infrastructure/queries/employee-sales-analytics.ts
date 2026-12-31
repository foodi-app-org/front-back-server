import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { getPeriodRange } from '@shared/utils/period-range.utils'
import { DateTime } from 'luxon'

import {
  salePartitionKeys, salePartitionTables, saleTimestampSql, unionPerPartition
} from '../../../status_order/infrastructure/persistence/sale-history.views'
import { ORDER_STATE_CONCLUDED } from '../../domain/sale-settlement'
import { ORIGINAL_MINOR_SQL } from '../repositories/sequelize-sales-facts.repository'

type SaleRow = { at: Date | string, amountMinor: string }
type CountRow = { label: string, count: number | string }
type MoneyRow = CountRow & { amountMinor: string }
type RefundTotals = { count: number | string, sales: number | string, amountMinor: string }

export async function employeeSalesAnalytics(input: {
  storeId: string
  actorId: string | null
  days: number
  timezone: string
  includeRefunds: boolean
}) {
  const { storeId, actorId, days, timezone, includeRefunds } = input
  const today = DateTime.now().setZone(timezone).startOf('day')
  const firstDay = today.minus({ days: days - 1 })
  const range = getPeriodRange({ preset: 'custom', from: firstDay.toISODate()!, to: today.toISODate()!, timezone })
  const emptyFacts = {
    sales: [] as SaleRow[],
    products: [] as CountRow[],
    paymentMethods: [] as MoneyRow[],
    refunds: null as RefundTotals | null,
    refundReasons: [] as MoneyRow[]
  }
  const facts = actorId ? await new SequelizeCashRepository(storeId).read(async tx => {
    // Attribute each concluded sale to exactly one employee: its first confirmed collection.
    // Starts from sale_index in the quarters of the range (indexed by status and date) and reads the
    // cashier of each sale's first collection with a lookup by sale; joining the payments first
    // makes SQLite read every payment of the store before reaching the few sales of the period.
    const fromMs = Date.parse(range.startAt)
    const toMs = Date.parse(range.endAt)
    const concludedIds = (await tx.query<{ idStatus: string }>(
      `SELECT "idStatus" FROM ${tx.table('order_status_types')} WHERE "state" = :concluded`,
      { concluded: ORDER_STATE_CONCLUDED })).map(row => row.idStatus)

    if (!concludedIds.length) return emptyFacts
    const keys = await salePartitionKeys(tx, { fromMs, toMs })
    const parts = await salePartitionTables(tx, keys)
    // Una venta corregida cuenta una sola vez: por su versión vigente, y a nombre de quien la vendió, no de quien la corrigió.
    const corrections = tx.table('sale_corrections')
    const cohortRows = unionPerPartition(parts, p => `
        SELECT o."saleId" AS "saleId", o."saleNo" AS "saleNo", '${p.key}' AS "partitionKey",
          ${saleTimestampSql('o."createdAtMs"')} AS "at", CAST(${ORIGINAL_MINOR_SQL} AS TEXT) AS "amountMinor"
        FROM ${p.index} i JOIN ${p.sale} o ON o."saleNo" = i."saleNo"
        WHERE i."idStatus" IN (:concludedIds) AND i."partitionKey" = '${p.key}'
          AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs
          AND NOT EXISTS (SELECT 1 FROM ${corrections} k WHERE k."saleId" = o."saleId" AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED')
          AND COALESCE((SELECT k."soldBy" FROM ${corrections} k WHERE k."resultSaleId" = o."saleId" AND k."status" = 'APPLIED'), (
            SELECT c."actorId" FROM ${tx.table('sale_payments')} c
            WHERE c."saleId" = o."saleId" AND c."idStore" = :storeId
              AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED' AND c."confirmedAt" IS NOT NULL
            ORDER BY c."confirmedAt", c."createdAt", c."id" LIMIT 1
          )) = :actorId`,
    'SELECT NULL AS "saleId", NULL AS "saleNo", NULL AS "partitionKey", NULL AS "at", NULL AS "amountMinor" WHERE 1 = 0')
    // MATERIALIZED (SQLite ≥ 3.35, PostgreSQL ≥ 12): computed once, then joined by sale; inlined,
    // the planner starts from every confirmed payment of the store.
    const cohort = `WITH cohort AS MATERIALIZED (SELECT "saleId", "saleNo", "partitionKey", "at", "amountMinor" FROM (${cohortRows}) x)`
    const params = { storeId, actorId, concludedIds, fromMs, toMs }
    const sales = await tx.query<SaleRow>(`${cohort} SELECT "at", "amountMinor" FROM cohort`, params)

    if (!sales.length) return emptyFacts

    // Lines live in the sale's own quarter: one indexed arm per partition, by saleNo.
    const cohortLines = unionPerPartition(parts, p => `
        SELECT l."name" AS "name", l."quantity" AS "quantity"
        FROM cohort c JOIN ${p.line} l ON l."saleNo" = c."saleNo"
        WHERE c."partitionKey" = '${p.key}' AND COALESCE(l."free", FALSE) = FALSE`,
    'SELECT NULL AS "name", NULL AS "quantity" WHERE 1 = 0')
    const products = await tx.query<CountRow>(`${cohort}
      SELECT COALESCE(NULLIF(TRIM(x."name"), ''), 'Producto sin nombre') AS "label",
        SUM(COALESCE(x."quantity", 0)) AS "count"
      FROM (${cohortLines}) x
      GROUP BY 1 HAVING SUM(COALESCE(x."quantity", 0)) > 0
      ORDER BY "count" DESC, "label" LIMIT 10`, params)
    const paymentMethods = await tx.query<MoneyRow>(`${cohort}
      SELECT COALESCE(NULLIF(TRIM(p."methodNameSnapshot"), ''), p."paymentKind", 'Sin método') AS "label",
        COUNT(DISTINCT p."saleId") AS "count",
        CAST(COALESCE(SUM(p."settlementAmountMinor"), 0) AS TEXT) AS "amountMinor"
      FROM cohort c JOIN ${tx.table('sale_payments')} p ON p."saleId" = c."saleId"
      WHERE p."idStore" = :storeId AND p."direction" = 'COLLECTION' AND p."status" = 'CONFIRMED'
      GROUP BY 1 ORDER BY SUM(p."settlementAmountMinor") DESC, "label"`, params)

    if (!includeRefunds) return { ...emptyFacts, sales, products, paymentMethods }

    const refundSource = `
      FROM cohort c JOIN ${tx.table('sale_refunds')} r ON r."saleId" = c."saleId"
      WHERE r."idStore" = :storeId AND r."status" = 'COMPLETED'
        AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt`
    const refundParams = { ...params, ...range }
    const [refunds] = await tx.query<RefundTotals>(`${cohort}
      SELECT COUNT(*) AS "count", COUNT(DISTINCT r."saleId") AS "sales",
        CAST(COALESCE(SUM(r."amountMinor"), 0) AS TEXT) AS "amountMinor"
      ${refundSource}`, refundParams)
    const refundReasons = await tx.query<MoneyRow>(`${cohort}
      SELECT COALESCE(NULLIF(TRIM(r."reason"), ''), 'Sin motivo registrado') AS "label",
        COUNT(*) AS "count", CAST(COALESCE(SUM(r."amountMinor"), 0) AS TEXT) AS "amountMinor"
      ${refundSource}
      GROUP BY 1 ORDER BY "count" DESC, "label" LIMIT 8`, refundParams)

    return { sales, products, paymentMethods, refunds, refundReasons }
  }) : emptyFacts
  const byDay = Array.from({ length: days }, (_, index) => ({
    date: firstDay.plus({ days: index }).toISODate()!, count: 0, minor: 0n
  }))
  const dayIndex = new Map(byDay.map(day => [day.date, day]))
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }))
  let merchandise = 0n

  for (const sale of facts.sales) {
    const amount = BigInt(sale.amountMinor)

    merchandise += amount
    const at = DateTime.fromJSDate(new Date(sale.at), { zone: timezone })
    const day = at.isValid ? dayIndex.get(at.toISODate()!) : undefined

    if (day) {
      day.count++
      day.minor += amount
      byHour[at.hour].count++
    }
  }
  const count = facts.sales.length

  return {
    available: actorId !== null,
    timezone,
    from: firstDay.toISODate()!,
    to: today.toISODate()!,
    count,
    merchandiseMinor: merchandise.toString(),
    averageMinor: count ? ((merchandise + BigInt(Math.floor(count / 2))) / BigInt(count)).toString() : '0',
    byDay: byDay.map(({ date, count, minor }) => ({ date, count, amountMinor: minor.toString() })),
    byHour,
    products: facts.products.map(row => ({ ...row, count: Number(row.count) })),
    paymentMethods: facts.paymentMethods.map(row => ({ ...row, count: Number(row.count) })),
    refunds: includeRefunds ? {
      count: Number(facts.refunds?.count ?? 0),
      sales: Number(facts.refunds?.sales ?? 0),
      amountMinor: facts.refunds?.amountMinor ?? '0',
      reasons: facts.refundReasons.map(row => ({ ...row, count: Number(row.count) }))
    } : null
  }
}
