import { DateTime } from 'luxon'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { getPeriodRange, toStoredUtcFormat } from '@shared/utils/period-range.utils'

import { ORDER_STATE_CONCLUDED } from '../domain/sale-settlement'
import { ORIGINAL_MINOR_SQL } from '../infrastructure/repositories/sequelize-sales-facts.repository'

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
    const cohort = `WITH cohort AS (
      SELECT o."stPId" AS "saleId", o."shoppingCartRefCode" AS "cartRef", o."createdAt" AS "at",
        CAST(${ORIGINAL_MINOR_SQL} AS TEXT) AS "amountMinor"
      FROM ${tx.table('orders_statuses')} o
      JOIN ${tx.table('order_status_types')} s ON s."idStatus" = o."idStatus"
      JOIN ${tx.table('sale_payments')} p ON p."idStore" = o."idStore" AND p."id" = (
        SELECT c."id" FROM ${tx.table('sale_payments')} c
        WHERE c."idStore" = o."idStore" AND c."saleId" = o."stPId"
          AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED' AND c."confirmedAt" IS NOT NULL
        ORDER BY c."confirmedAt", c."createdAt", c."id" LIMIT 1
      )
      WHERE o."idStore" = :storeId AND s."state" = :concluded AND p."actorId" = :actorId
        AND o."createdAt" >= :saleStart AND o."createdAt" < :saleEnd
    )`
    const params = {
      storeId, actorId, concluded: ORDER_STATE_CONCLUDED,
      saleStart: toStoredUtcFormat(range.startAt), saleEnd: toStoredUtcFormat(range.endAt)
    }
    const sales = await tx.query<SaleRow>(`${cohort} SELECT "at", "amountMinor" FROM cohort`, params)
    if (!sales.length) return emptyFacts

    const products = await tx.query<CountRow>(`${cohort}
      SELECT COALESCE(NULLIF(TRIM(p."pName"), ''), 'Producto sin nombre') AS "label",
        SUM(COALESCE(sc."cantProducts", 0)) AS "count"
      FROM cohort c JOIN ${tx.table('shopping_carts')} sc ON sc."shoppingCartRefCode" = c."cartRef"
      LEFT JOIN ${tx.table('product_models_sold')} p ON p."pId" = sc."pId"
      WHERE sc."idStore" = :storeId AND COALESCE(sc."free", FALSE) = FALSE
      GROUP BY 1 HAVING SUM(COALESCE(sc."cantProducts", 0)) > 0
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
