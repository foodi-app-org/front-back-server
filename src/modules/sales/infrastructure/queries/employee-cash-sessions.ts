import type { CashSession } from '@modules/cash_management/domain/entities/cash.entity'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { policyOf } from '@modules/cash_management/domain/services/cash-state'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { CASH_ACCESS_CONFIG } from '@modules/cash_management/infrastructure/validators/cash-access'

import { saleViewsOf } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { ORDER_STATE_CONCLUDED } from '../../domain/sale-settlement'
import { ORIGINAL_MINOR_SQL } from '../repositories/sequelize-sales-facts.repository'

const SESSION_PAGE_SIZE = 10
const EVENT_PAGE_SIZE = 25

type Scope = { storeId: string, employeeId: string }
type SessionRow = CashSession & { registerName: string }
type EventRow = {
  id: string
  kind: string
  direction: string | null
  at: string | Date
  status: string | null
  reference: string | null
  method: string | null
  reason: string | null
  amountMinor: string | null
}

const dateText = (value: string | Date | null) => value instanceof Date ? value.toISOString() : value
const view = (row: SessionRow, employeeId: string) => ({
  id: row.id,
  registerName: row.registerName,
  status: row.status,
  businessDate: row.businessDate,
  openedAt: dateText(row.openedAt),
  closedAt: dateText(row.closedAt),
  openedByEmployee: row.openedBy === employeeId,
  closedByEmployee: row.closedBy === employeeId,
  approvedByEmployee: row.approvedBy === employeeId
})

function participatedSql(tx: TransactionPort) {
  return `(
    s."openedBy" = :employeeId OR s."closedBy" = :employeeId OR s."approvedBy" = :employeeId
    OR EXISTS (SELECT 1 FROM ${tx.table('sale_payments')} p
      WHERE p."idStore" = s."idStore" AND p."sessionId" = s."id" AND p."actorId" = :employeeId)
    OR EXISTS (SELECT 1 FROM ${tx.table('cash_movements')} m
      WHERE m."idStore" = s."idStore" AND m."sessionId" = s."id" AND m."actorId" = :employeeId)
    OR EXISTS (SELECT 1 FROM ${tx.table('cash_counts')} c
      WHERE c."idStore" = s."idStore" AND c."sessionId" = s."id" AND c."countedBy" = :employeeId)
  )`
}

function sessionSelect(tx: TransactionPort) {
  return `SELECT s.*, r."name" AS "registerName"
    FROM ${tx.table('cash_sessions')} s
    JOIN ${tx.table('cash_registers')} r ON r."id" = s."registerId" AND r."idStore" = s."idStore"
    WHERE s."idStore" = :storeId AND ${participatedSql(tx)}`
}

export async function employeeCashSessions(scope: Scope, page: number) {
  return new SequelizeCashRepository(scope.storeId).read(async tx => {
    const rows = await tx.query<SessionRow>(`${sessionSelect(tx)}
      ORDER BY s."openedAt" DESC, s."id" DESC LIMIT :limit OFFSET :offset`,
    { ...scope, limit: SESSION_PAGE_SIZE + 1, offset: (page - 1) * SESSION_PAGE_SIZE })

    return { sessions: rows.slice(0, SESSION_PAGE_SIZE).map(row => view(row, scope.employeeId)), hasMore: rows.length > SESSION_PAGE_SIZE }
  })
}

export async function employeeCashSessionActivity(input: Scope & {
  sessionId: string
  viewerId: string
  page: number
  includeRefundReasons: boolean
}) {
  const { storeId, employeeId, sessionId, viewerId, page, includeRefundReasons } = input

  return new SequelizeCashRepository(storeId).read(async tx => {
    const params = { storeId, employeeId, sessionId, concluded: ORDER_STATE_CONCLUDED }
    const [row] = await tx.query<SessionRow>(`${sessionSelect(tx)} AND s."id" = :sessionId`, params)

    if (!row) return null
    const session = view(row, employeeId)

    // Apply the same blind-count rule as the cash movement and reconciliation endpoints.
    if (CASH_ACCESS_CONFIG.enforceBlindCount && row.openedBy === viewerId && row.status !== 'CLOSED' &&
        !row.closingCountId && policyOf(row).blindCountRequired) {
      return { session, traceAvailable: false, summary: null, products: [], productsTruncated: false, events: [], hasMore: false }
    }

    // The first confirmed collection identifies the employee and shift for each concluded sale.
    const sales = `WITH sales AS (
      SELECT o."shoppingCartRefCode" AS "cartRef", ${ORIGINAL_MINOR_SQL} AS "merchandise"
      FROM ${tx.table('sale_payments')} p
      JOIN ${(await saleViewsOf(tx)).orders} o ON o."stPId" = p."saleId" AND o."idStore" = p."idStore"
      JOIN ${tx.table('order_status_types')} st ON st."idStatus" = o."idStatus" AND st."state" = :concluded
      WHERE p."idStore" = :storeId AND p."sessionId" = :sessionId AND p."actorId" = :employeeId AND p."id" = (
        SELECT c."id" FROM ${tx.table('sale_payments')} c
        WHERE c."idStore" = o."idStore" AND c."saleId" = o."stPId"
          AND c."direction" = 'COLLECTION' AND c."status" = 'CONFIRMED' AND c."confirmedAt" IS NOT NULL
        ORDER BY c."confirmedAt", c."createdAt", c."id" LIMIT 1
      )
    )`
    const [sold] = await tx.query<{ count: string | number, merchandiseMinor: string }>(`${sales}
      SELECT COUNT(*) AS "count", CAST(COALESCE(SUM("merchandise"), 0) AS TEXT) AS "merchandiseMinor" FROM sales`, params)
    const products = await tx.query<{ label: string, count: string | number }>(`${sales}
      SELECT COALESCE(NULLIF(TRIM(p."pName"), ''), 'Producto sin nombre') AS "label",
        SUM(COALESCE(sc."cantProducts", 0)) AS "count"
      FROM sales s JOIN ${(await saleViewsOf(tx)).carts} sc ON sc."shoppingCartRefCode" = s."cartRef" AND sc."idStore" = :storeId
      LEFT JOIN ${(await saleViewsOf(tx)).sold} p ON p."pId" = sc."pId"
      WHERE COALESCE(sc."free", FALSE) = FALSE
      GROUP BY 1 HAVING SUM(COALESCE(sc."cantProducts", 0)) > 0
      ORDER BY "count" DESC, "label" LIMIT 21`, params)
    const [money] = await tx.query<{ collectedMinor: string, refundedMinor: string }>(`
      SELECT CAST(COALESCE(SUM(CASE WHEN "direction" = 'COLLECTION' THEN "settlementAmountMinor" END), 0) AS TEXT) AS "collectedMinor",
        CAST(COALESCE(SUM(CASE WHEN "direction" = 'REFUND' THEN "settlementAmountMinor" END), 0) AS TEXT) AS "refundedMinor"
      FROM ${tx.table('sale_payments')}
      WHERE "idStore" = :storeId AND "sessionId" = :sessionId AND "actorId" = :employeeId AND "status" = 'CONFIRMED'`, params)
    const events = await tx.query<EventRow>(`
      SELECT * FROM (
        SELECT p."id", p."direction" AS "kind",
          CASE WHEN p."direction" = 'COLLECTION' THEN 'IN' ELSE 'OUT' END AS "direction",
          p."confirmedAt" AS "at", p."status",
          o."pCodeRef" AS "reference", p."methodNameSnapshot" AS "method",
          ${includeRefundReasons ? 'r."reason"' : 'NULL'} AS "reason",
          CAST(p."settlementAmountMinor" AS TEXT) AS "amountMinor"
        FROM ${tx.table('sale_payments')} p
        LEFT JOIN ${(await saleViewsOf(tx)).orders} o ON o."idStore" = p."idStore" AND o."stPId" = p."saleId"
        ${includeRefundReasons ? `LEFT JOIN ${tx.table('sale_refunds')} r ON r."idStore" = p."idStore" AND r."paymentId" = p."id"` : ''}
        WHERE p."idStore" = :storeId AND p."sessionId" = :sessionId AND p."actorId" = :employeeId
        UNION ALL
        SELECT m."id", m."type", m."direction", m."createdAt", NULL, m."reference", NULL, m."reason",
          CAST(m."amountMinor" AS TEXT)
        FROM ${tx.table('cash_movements')} m
        WHERE m."idStore" = :storeId AND m."sessionId" = :sessionId AND m."actorId" = :employeeId
        UNION ALL
        SELECT c."id", 'COUNT_' || c."phase", NULL, c."countedAt", c."status", NULL, NULL, c."notes",
          CAST(c."countedMinor" AS TEXT)
        FROM ${tx.table('cash_counts')} c
        WHERE c."idStore" = :storeId AND c."sessionId" = :sessionId AND c."countedBy" = :employeeId
        UNION ALL
        SELECT s."id", 'OPEN', NULL, s."openedAt", NULL, NULL, NULL, NULL, NULL
        FROM ${tx.table('cash_sessions')} s
        WHERE s."idStore" = :storeId AND s."id" = :sessionId AND s."openedBy" = :employeeId
        UNION ALL
        SELECT s."id", 'APPROVE', NULL, s."approvedAt", NULL, NULL, NULL, NULL, NULL
        FROM ${tx.table('cash_sessions')} s
        WHERE s."idStore" = :storeId AND s."id" = :sessionId AND s."approvedBy" = :employeeId AND s."approvedAt" IS NOT NULL
        UNION ALL
        SELECT s."id", 'CLOSE', NULL, s."closedAt", NULL, NULL, NULL, NULL, NULL
        FROM ${tx.table('cash_sessions')} s
        WHERE s."idStore" = :storeId AND s."id" = :sessionId AND s."closedBy" = :employeeId AND s."closedAt" IS NOT NULL
      ) trace
      ORDER BY "at" DESC, "kind", "id" DESC LIMIT :limit OFFSET :offset`,
    { ...params, limit: EVENT_PAGE_SIZE + 1, offset: (page - 1) * EVENT_PAGE_SIZE })

    return {
      session,
      traceAvailable: true,
      summary: { count: Number(sold.count), merchandiseMinor: sold.merchandiseMinor, ...money },
      products: products.slice(0, 20).map(product => ({ ...product, count: Number(product.count) })),
      productsTruncated: products.length > 20,
      events: events.slice(0, EVENT_PAGE_SIZE).map(event => ({ ...event, id: `${event.kind}:${event.id}`, at: dateText(event.at) })),
      hasMore: events.length > EVENT_PAGE_SIZE
    }
  })
}
