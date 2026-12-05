import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { toStoredUtcFormat } from '@shared/utils/period-range.utils'

import type { RefundFact, SaleFacts } from '../../domain/sale-settlement'
import { ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED } from '../../domain/sale-settlement'
import type { ActivityRefundRow, ActivityUnpaidCancellationRow } from '../../domain/financial-activity'
import type { MoneyMovement, PeriodRefund } from '../../domain/sales-indicators'

export type FactsRange = { startAt: string; endAt: string }

type SaleRow = {
  saleId: string; saleReference: string; orderState: number | string; createdAt: string | Date
  originalMinor: number | string | null; soldUnits: number | string | null
}
type RefundRow = {
  saleId: string; status: RefundFact['status']; amountMinor: number | string; units: number | string | null
  confirmedAt: string | Date | null; cancelledAt: string | Date | null; requestedAt: string | Date
}

const iso = (value: string | Date | null): string | null => {
  if (value === null || value === undefined) return null
  const parsed = value instanceof Date
    ? value
    : new Date(String(value).trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z'))
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}
const minor = (value: unknown): bigint => BigInt(String(value ?? 0).split('.')[0])

/**
 * Recognized merchandise of a sale in minor units: the persisted net (after
 * discount) or, for legacy rows without it, gross minus discount (never < 0).
 * Rounded once, in SQL, from the decimal column; everything after is integer.
 */
export const ORIGINAL_MINOR_SQL = `CAST(ROUND(100 * CASE
    WHEN o."netTotal" IS NOT NULL THEN CASE WHEN o."netTotal" < 0 THEN 0 ELSE o."netTotal" END
    WHEN COALESCE(o."totalProductsPrice", 0) - COALESCE(o."discountAmount", 0) < 0 THEN 0
    ELSE COALESCE(o."totalProductsPrice", 0) - COALESCE(o."discountAmount", 0)
  END) AS BIGINT)`

/**
 * Reads the authoritative facts behind sales indicators and settlement states.
 * Tenant-scoped through the cash TransactionPort (dialect-aware table names).
 * Text dates differ per table in SQLite: orders use Sequelize's format, the
 * financial tables ISO-8601, so each bound is passed in its column's format.
 */
export class SequelizeSalesFactsRepository {
  private readonly cash: CashRepository

  constructor (readonly storeId: string, cash?: CashRepository) {
    this.cash = cash ?? new SequelizeCashRepository(storeId)
  }

  private read<T> (work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.cash.read ? this.cash.read(work) : this.cash.transaction(work)
  }

  private within<T> (tx: TransactionPort | undefined, work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return tx ? work(tx) : this.read(work)
  }

  /**
   * Cohort, period refunds and money movements read in ONE transaction, so a
   * refund confirmed between reads cannot appear in one source and not the other.
   * Sequential on purpose: a transaction serves one statement at a time.
   */
  async snapshot (range: FactsRange): Promise<{ cohort: SaleFacts[]; periodRefunds: PeriodRefund[]; movements: MoneyMovement[] }> {
    return this.read(async tx => ({
      cohort: await this.cohort(range, tx),
      periodRefunds: await this.periodRefunds(range, tx),
      movements: await this.movements(range, tx)
    }))
  }

  private saleSelect (tx: TransactionPort): string {
    return `SELECT o."stPId" AS "saleId", o."pCodeRef" AS "saleReference", t."state" AS "orderState",
        o."createdAt" AS "createdAt", ${ORIGINAL_MINOR_SQL} AS "originalMinor",
        (SELECT COALESCE(SUM(sc."cantProducts"), 0) FROM ${tx.table('shopping_carts')} sc
          WHERE sc."shoppingCartRefCode" = o."shoppingCartRefCode") AS "soldUnits"
      FROM ${tx.table('orders_statuses')} o
      INNER JOIN ${tx.table('order_status_types')} t ON t."idStatus" = o."idStatus"`
  }

  private async attachRefunds (tx: TransactionPort, sales: SaleRow[]): Promise<SaleFacts[]> {
    if (!sales.length) return []
    const ids = sales.map(s => s.saleId)
    const refunds = await tx.query<RefundRow>(
      `SELECT r."saleId", r."status", r."amountMinor", r."confirmedAt", r."cancelledAt", r."requestedAt",
          (SELECT COALESCE(SUM(i."quantity"), 0) FROM ${tx.table('sale_refund_items')} i WHERE i."refundId" = r."id") AS "units"
        FROM ${tx.table('sale_refunds')} r
        WHERE r."idStore" = :store AND r."saleId" IN (:ids)`,
      { store: this.storeId, ids })
    const bySale = new Map<string, RefundFact[]>()
    for (const r of refunds) {
      const list = bySale.get(r.saleId) ?? []
      list.push({
        status: r.status,
        amountMinor: minor(r.amountMinor),
        units: Number(r.units ?? 0),
        confirmedAt: iso(r.confirmedAt),
        cancelledAt: iso(r.cancelledAt),
        requestedAt: iso(r.requestedAt) ?? new Date(0).toISOString()
      })
      bySale.set(r.saleId, list)
    }
    return sales.map(s => ({
      saleId: s.saleId,
      saleReference: s.saleReference,
      orderState: Number(s.orderState),
      createdAt: iso(s.createdAt) ?? '',
      originalMinor: minor(s.originalMinor),
      soldUnits: Number(s.soldUnits ?? 0),
      refunds: bySale.get(s.saleId) ?? []
    }))
  }

  /** Concluded and rejected orders created in [startAt, endAt), with all their refunds. */
  async cohort (range: FactsRange, within?: TransactionPort): Promise<SaleFacts[]> {
    return this.within(within, async tx => this.attachRefunds(tx, await tx.query<SaleRow>(
      `${this.saleSelect(tx)}
        WHERE o."idStore" = :store AND t."state" IN (:states)
          AND o."createdAt" >= :startAt AND o."createdAt" < :endAt`,
      { store: this.storeId, states: [ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED],
        startAt: toStoredUtcFormat(range.startAt), endAt: toStoredUtcFormat(range.endAt) })))
  }

  /** Facts for specific sales (order list / detail), any state, by sale reference (pCodeRef). */
  async byReferences (references: readonly string[]): Promise<SaleFacts[]> {
    if (!references.length) return []
    return this.read(async tx => this.attachRefunds(tx, await tx.query<SaleRow>(
      `${this.saleSelect(tx)} WHERE o."idStore" = :store AND o."pCodeRef" IN (:refs)`,
      { store: this.storeId, refs: [...new Set(references)] })))
  }

  /** Completed refunds confirmed in [startAt, endAt), whatever the sale date. */
  async periodRefunds (range: FactsRange, within?: TransactionPort): Promise<PeriodRefund[]> {
    return this.within(within, async tx => (await tx.query<{ saleId: string; amountMinor: number | string }>(
      // Same population as the gross: refunds of concluded sales only, so a refund
      // can never subtract from a sale that never added (e.g. a later status change).
      `SELECT r."saleId", r."amountMinor" FROM ${tx.table('sale_refunds')} r
        INNER JOIN ${tx.table('orders_statuses')} o ON o."stPId" = r."saleId" AND o."idStore" = r."idStore"
        INNER JOIN ${tx.table('order_status_types')} t ON t."idStatus" = o."idStatus"
        WHERE r."idStore" = :store AND r."status" = 'COMPLETED' AND t."state" = :concluded
          AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt`,
      { store: this.storeId, concluded: ORDER_STATE_CONCLUDED,
        startAt: new Date(range.startAt).toISOString(), endAt: new Date(range.endAt).toISOString() }))
      .map(r => ({ saleId: r.saleId, amountMinor: minor(r.amountMinor) })))
  }

  /** Confirmed money movements (collections and refunds) in [startAt, endAt). */
  async movements (range: FactsRange, within?: TransactionPort): Promise<MoneyMovement[]> {
    return this.within(within, async tx => (await tx.query<{ direction: MoneyMovement['direction']; amountMinor: number | string }>(
      `SELECT p."direction", p."settlementAmountMinor" AS "amountMinor" FROM ${tx.table('sale_payments')} p
        WHERE p."idStore" = :store AND p."status" = 'CONFIRMED'
          AND p."confirmedAt" >= :startAt AND p."confirmedAt" < :endAt`,
      { store: this.storeId, startAt: new Date(range.startAt).toISOString(), endAt: new Date(range.endAt).toISOString() }))
      .map(p => ({ direction: p.direction, amountMinor: minor(p.amountMinor) })))
  }

  /** Latest refunds (any status) with the payment method and whether a paid cancellation produced them. */
  async recentRefunds (limit: number, saleReference?: string | null): Promise<ActivityRefundRow[]> {
    type Row = Omit<ActivityRefundRow, 'amountMinor' | 'cancellation' | 'requestedAt' | 'confirmedAt' | 'cancelledAt'> & {
      amountMinor: number | string; cancellation: number | string | null
      requestedAt: string | Date; confirmedAt: string | Date | null; cancelledAt: string | Date | null
    }
    const rows = await this.read(tx => tx.query<Row>(
      `SELECT r."id", r."saleId", r."saleReference", r."status", r."amountMinor", r."reason",
          r."requestedAt", r."requestedBy", r."confirmedAt", r."confirmedBy", r."cancelledAt", r."cancelledBy", r."cancelReason",
          (SELECT COUNT(*) FROM ${tx.table('sale_cancellation_operations')} c
            WHERE c."idStore" = r."idStore" AND c."refundId" = r."id") AS "cancellation",
          p."paymentKind" AS "methodKind", p."methodNameSnapshot" AS "methodName"
        FROM ${tx.table('sale_refunds')} r
        LEFT JOIN ${tx.table('sale_payments')} p
          ON p."idStore" = r."idStore" AND p."id" = COALESCE(r."paymentId", r."originalPaymentId")
        WHERE r."idStore" = :store AND (:ref IS NULL OR r."saleReference" = :ref)
        ORDER BY COALESCE(r."confirmedAt", r."cancelledAt", r."requestedAt") DESC
        LIMIT :limit`,
      { store: this.storeId, limit, ref: saleReference ?? null }))

    return rows.map(r => ({
      ...r,
      amountMinor: minor(r.amountMinor),
      cancellation: Number(r.cancellation ?? 0) > 0,
      requestedAt: iso(r.requestedAt) ?? new Date(0).toISOString(),
      confirmedAt: iso(r.confirmedAt),
      cancelledAt: iso(r.cancelledAt)
    }))
  }

  /** Orders rejected without collection (unpaid cancellations). */
  async recentUnpaidCancellations (limit: number, saleReference?: string | null): Promise<ActivityUnpaidCancellationRow[]> {
    const rows = await this.read(tx => tx.query<{ id: string; saleReference: string; reason: string; requestedBy: string; occurredAt: string | Date }>(
      // The ORDER_REJECTED event time is immutable; updatedAt may change later.
      `SELECT c."id", c."saleReference", c."reason", c."requestedBy", e."occurredAt" AS "occurredAt"
        FROM ${tx.table('sale_cancellation_operations')} c
        INNER JOIN ${tx.table('sale_cancellation_events')} e
          ON e."idStore" = c."idStore" AND e."operationId" = c."id" AND e."phase" = 'ORDER_REJECTED'
        WHERE c."idStore" = :store AND c."kind" = 'UNPAID_ORDER' AND c."phase" = 'ORDER_REJECTED'
          AND (:ref IS NULL OR c."saleReference" = :ref)
        ORDER BY e."occurredAt" DESC LIMIT :limit`,
      { store: this.storeId, limit, ref: saleReference ?? null }))

    return rows.map(r => ({ ...r, occurredAt: iso(r.occurredAt) ?? new Date(0).toISOString() }))
  }

  /** Facts by sale id (activity scope). */
  async bySaleIds (saleIds: readonly string[], within?: TransactionPort): Promise<SaleFacts[]> {
    if (!saleIds.length) return []
    return this.within(within, async tx => this.attachRefunds(tx, await tx.query<SaleRow>(
      `${this.saleSelect(tx)} WHERE o."idStore" = :store AND o."stPId" IN (:ids)`,
      { store: this.storeId, ids: [...new Set(saleIds)] })))
  }
}
