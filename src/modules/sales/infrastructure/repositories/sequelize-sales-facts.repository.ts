import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { isMissingTable } from '@shared/infrastructure/db/sequelize/missing-table'

import {
 salesInRange,saleViewsOf, soldUnitsOf
} from '../../../status_order/infrastructure/persistence/sale-history.views'
import type { ActivityRefundRow, ActivityUnpaidCancellationRow } from '../../domain/financial-activity'
import type { RefundFact, SaleFacts } from '../../domain/sale-settlement'
import { ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED } from '../../domain/sale-settlement'
import type {
 MoneyMovement, PeriodRefund, SalesIndicatorsInput
} from '../../domain/sales-indicators'
import { ORIGINAL_MINOR_SQL } from '../persistence/sale-amounts.sql'
import { rollupSlots } from '../persistence/sale-rollup'
import { isCorrectionRefundSql, periodCorrections } from '../queries/period-corrections'

export type FactsRange = { startAt: string; endAt: string }

type SaleRow = {
  saleId: string; saleReference: string; orderState: number | string; createdAt: string | Date
  originalMinor: number | string | null
}
type RefundRow = {
  id: string; saleId: string; status: RefundFact['status']; amountMinor: number | string; units: number | string | null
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

export { ORIGINAL_MINOR_SQL }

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

  /**
   * Tenant tables hold one store: the projections expose it as "idStore". The range paths read the
   * partitions directly, so they check it here (same isolation as `o."idStore" = :store`).
   */
  private ownsTables (tx: TransactionPort): boolean {
    return (/tenant_([^."]+)/.exec(tx.table('sale_index'))?.[1] ?? '') === this.storeId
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
  async snapshot (range: FactsRange): Promise<Omit<SalesIndicatorsInput, 'cutoff'>> {
    return this.read(async tx => {
      const { refunded, withoutRefunds } = await this.splitCohort(range, tx)

      return {
        cohort: refunded,
        withoutRefunds,
        periodRefunds: await this.periodRefunds(range, tx),
        movements: await this.movements(range, tx),
        corrections: await periodCorrections(tx, this.storeId, range),
        correctionRefundIds: await this.correctionRefunds(tx, refunded.length > 0)
      }
    })
  }

  /**
   * Internal refunds of the applied corrections of the store (few: each needs the owner's approval), or only
   * those of `saleIds` when given (partial index sale_corrections_next_version).
   */
  private async correctionRefunds (tx: TransactionPort, needed: boolean, saleIds?: readonly string[]): Promise<Set<string>> {
    if (!needed) return new Set()
    const rows = await tx.query<{ refundId: string }>(
      `SELECT k."refundId" AS "refundId" FROM ${tx.table('sale_corrections')} k WHERE k."idStore" = :store AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED'${saleIds ? ' AND k."saleId" IN (:saleIds)' : ''}`,
      { store: this.storeId, ...(saleIds ? { saleIds } : {}) })

    return new Set(rows.map(row => row.refundId))
  }

  /**
   * The indicator cohort split by volume: sales WITHOUT any refund as totals per state, computed in
   * SQL quarter by quarter from sale_index (their settlement is fixed: PAID or CANCELLED), and full
   * facts only for the sales that have refunds. A year of 400 k sales one fact each: ~4 s in JS.
   */
  private async splitCohort (range: FactsRange, tx: TransactionPort): Promise<{ refunded: SaleFacts[]; withoutRefunds: NonNullable<SalesIndicatorsInput['withoutRefunds']> }> {
    const states = new Map((await tx.query<{ idStatus: string; state: number | string }>(
      `SELECT "idStatus", "state" FROM ${tx.table('order_status_types')} WHERE "state" IN (:states)`,
      { states: [ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED] })).map(row => [row.idStatus, Number(row.state)]))
    const withoutRefunds = { concludedCount: 0, concludedMinor: 0n, rejectedCount: 0 }

    if (!states.size || !this.ownsTables(tx)) return { refunded: [], withoutRefunds }
    const fromMs = new Date(range.startAt).getTime(); const toMs = new Date(range.endAt).getTime()
    const refunds = tx.table('sale_refunds')
    const ids = (await tx.query<{ saleId: string }>(
      `SELECT DISTINCT x."saleId" FROM ${refunds} r JOIN ${tx.table('sale_index')} x ON x."saleId" = r."saleId"
        WHERE r."idStore" = :store AND x."createdAtMs" >= :fromMs AND x."createdAtMs" < :toMs AND x."idStatus" IN (:statusIds)`,
      { store: this.storeId, fromMs, toMs, statusIds: [...states.keys()] })).map(row => row.saleId)
    const refunded = await this.bySaleIds(ids, tx)

    // Every sale of the cohort from the rollup (sale-rollup.ts, exact), minus the few with refunds,
    // which are read one by one: what remains is the cohort without refunds.
    for (const row of await rollupSlots(tx, { fromMs, toMs, statusIds: [...states.keys()] })) {
      const state = states.get(row.idStatus)

      if (state === ORDER_STATE_CONCLUDED) {
        withoutRefunds.concludedCount += row.sales
        withoutRefunds.concludedMinor += row.originalMinor
      } else if (state === ORDER_STATE_REJECTED) withoutRefunds.rejectedCount += row.sales
    }
    for (const sale of refunded) {
      if (sale.orderState === ORDER_STATE_CONCLUDED) {
        withoutRefunds.concludedCount -= 1
        withoutRefunds.concludedMinor -= sale.originalMinor
      } else if (sale.orderState === ORDER_STATE_REJECTED) withoutRefunds.rejectedCount -= 1
    }

    return { refunded, withoutRefunds }
  }

  /** Sold units are attached afterwards (soldUnitsOf): per sale partition, by the line index. */
  private async saleSelect (tx: TransactionPort): Promise<string> {
    return `SELECT o."stPId" AS "saleId", o."pCodeRef" AS "saleReference", t."state" AS "orderState",
        o."createdAt" AS "createdAt", ${ORIGINAL_MINOR_SQL} AS "originalMinor"
      FROM ${(await saleViewsOf(tx)).orders} o
      INNER JOIN ${tx.table('order_status_types')} t ON t."idStatus" = o."idStatus"`
  }

  /**
   * Refunds and sold units of the given sales. With `rangeMs` (a cohort) both are read by the sales'
   * creation range instead of an IN list of every sale: a year of 400 k sales made the list itself
   * the bottleneck. Units come from the line partitions (never from the carts projection per sale).
   */
  private async attachRefunds (tx: TransactionPort, sales: SaleRow[], rangeMs?: { fromMs: number; toMs: number }, known?: Map<string, number>): Promise<SaleFacts[]> {
    if (!sales.length) return []
    const ids = sales.map(s => s.saleId)
    const units = known ?? await soldUnitsOf(tx, ids)
    const refundsOf = rangeMs
      ? `r."saleId" IN (SELECT x."saleId" FROM ${tx.table('sale_index')} x WHERE x."createdAtMs" >= :fromMs AND x."createdAtMs" < :toMs)`
      : 'r."saleId" IN (:ids)'
    const refunds = await tx.query<RefundRow>(
      `SELECT r."id", r."saleId", r."status", r."amountMinor", r."confirmedAt", r."cancelledAt", r."requestedAt",
          (SELECT COALESCE(SUM(i."quantity"), 0) FROM ${tx.table('sale_refund_items')} i WHERE i."refundId" = r."id") AS "units"
        FROM ${tx.table('sale_refunds')} r
        WHERE r."idStore" = :store AND ${refundsOf}`,
      rangeMs ? { store: this.storeId, ...rangeMs } : { store: this.storeId, ids })
    const bySale = new Map<string, RefundFact[]>()

    for (const r of refunds) {
      const list = bySale.get(r.saleId) ?? []

      list.push({
        id: r.id,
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
      soldUnits: units.get(s.saleId) ?? 0,
      refunds: bySale.get(s.saleId) ?? []
    }))
  }

  /** Concluded and rejected orders created in [startAt, endAt), with all their refunds. */
  async cohort (range: FactsRange, within?: TransactionPort): Promise<SaleFacts[]> {
    return this.within(within, async tx => {
      if (!this.ownsTables(tx)) return []
      // Quarter by quarter from sale_index (status + date index): through the orders projection a
      // year of 400 k sales took 18 s (see salesInRange).
      const states = new Map((await tx.query<{ idStatus: string; state: number | string }>(
        `SELECT "idStatus", "state" FROM ${tx.table('order_status_types')} WHERE "state" IN (:states)`,
        { states: [ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED] })).map(row => [row.idStatus, row.state]))
      const fromMs = new Date(range.startAt).getTime(); const toMs = new Date(range.endAt).getTime()
      const sales = await salesInRange(tx, { fromMs, toMs, statusIds: [...states.keys()], select: `${ORIGINAL_MINOR_SQL} AS "originalMinor"` })
      const units = new Map(sales.map(sale => [sale.saleId, sale.soldUnits]))

      return this.attachRefunds(tx, sales.map(sale => ({
        saleId: sale.saleId, saleReference: sale.pCodeRef, orderState: states.get(sale.idStatus) as number | string,
        createdAt: new Date(sale.createdAtMs), originalMinor: sale.originalMinor as number | string | null
      })), { fromMs, toMs }, units)
    })
  }

  /** Facts for specific sales (order list / detail), any state, by sale reference (pCodeRef). */
  async byReferences (references: readonly string[]): Promise<SaleFacts[]> {
    if (!references.length) return []

    return this.read(async tx => {
      const facts = await this.attachRefunds(tx, await tx.query<SaleRow>(
        `${await this.saleSelect(tx)} WHERE o."idStore" = :store AND o."pCodeRef" IN (:refs)`,
        { store: this.storeId, refs: [...new Set(references)] }))
      // Only a refunded sale can be a replaced version: a listing without refunds reads nothing else.
      const refunded = facts.filter(fact => fact.refunds.length > 0).map(fact => fact.saleId)
      // Without the corrections table (pending migrations) nothing was corrected. Keep this read the last one:
      // in PostgreSQL the failed statement aborts the transaction.
      const internal = await this.correctionRefunds(tx, refunded.length > 0, refunded).catch((error: unknown) => {
        if (!isMissingTable(error)) throw error

        return new Set<string>()
      })

      return internal.size ? facts.map(fact => ({ ...fact, corrected: fact.refunds.some(refund => refund.id !== undefined && internal.has(refund.id)) })) : facts
    })
  }

  /** Completed refunds confirmed in [startAt, endAt), whatever the sale date, without the internal ones of a correction. */
  async periodRefunds (range: FactsRange, within?: TransactionPort): Promise<PeriodRefund[]> {
    return this.within(within, async tx => (await tx.query<{ saleId: string; amountMinor: number | string }>(
      // Same population as the gross: refunds of concluded sales only, so a refund
      // can never subtract from a sale that never added (e.g. a later status change).
      `SELECT r."saleId", r."amountMinor" FROM ${tx.table('sale_refunds')} r
        INNER JOIN ${(await saleViewsOf(tx)).saleIndex} o ON o."stPId" = r."saleId" AND o."idStore" = r."idStore"
        INNER JOIN ${tx.table('order_status_types')} t ON t."idStatus" = o."idStatus"
        WHERE r."idStore" = :store AND r."status" = 'COMPLETED' AND t."state" = :concluded
          AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt
          AND NOT ${isCorrectionRefundSql(tx.table('sale_corrections'), 'r."id"')}`,
      { store: this.storeId, concluded: ORDER_STATE_CONCLUDED,
        startAt: new Date(range.startAt).toISOString(), endAt: new Date(range.endAt).toISOString() }))
      .map(r => ({ saleId: r.saleId, amountMinor: minor(r.amountMinor) })))
  }

  /** Confirmed money movements (collections and refunds) in [startAt, endAt), one total per direction. */
  async movements (range: FactsRange, within?: TransactionPort): Promise<MoneyMovement[]> {
    // Summed per direction in SQL (the indicators only add them up): a year has one payment per sale.
    return this.within(within, async tx => (await tx.query<{ direction: MoneyMovement['direction']; amountMinor: number | string }>(
      `SELECT p."direction", SUM(p."settlementAmountMinor") AS "amountMinor" FROM ${tx.table('sale_payments')} p
        WHERE p."idStore" = :store AND p."status" = 'CONFIRMED'
          AND p."confirmedAt" >= :startAt AND p."confirmedAt" < :endAt
        GROUP BY p."direction"`,
      { store: this.storeId, startAt: new Date(range.startAt).toISOString(), endAt: new Date(range.endAt).toISOString() }))
      .map(p => ({ direction: p.direction, amountMinor: minor(p.amountMinor) })))
  }

  /**
   * Latest refunds (any status) with the payment method and whether a paid cancellation produced them. The
   * internal refund of a content correction is not a customer refund: only the history of its sale lists it.
   */
  async recentRefunds (limit: number, saleReference?: string | null): Promise<ActivityRefundRow[]> {
    type Row = Omit<ActivityRefundRow, 'amountMinor' | 'cancellation' | 'requestedAt' | 'confirmedAt' | 'cancelledAt'> & {
      amountMinor: number | string; cancellation: number | string | null
      requestedAt: string | Date; confirmedAt: string | Date | null; cancelledAt: string | Date | null
    }
    const list = (withInternal: boolean): Promise<Row[]> => this.read(tx => tx.query<Row>(
      `SELECT r."id", r."saleId", r."saleReference", r."status", r."amountMinor", r."reason",
          r."requestedAt", r."requestedBy", r."confirmedAt", r."confirmedBy", r."cancelledAt", r."cancelledBy", r."cancelReason",
          (SELECT COUNT(*) FROM ${tx.table('sale_cancellation_operations')} c
            WHERE c."idStore" = r."idStore" AND c."refundId" = r."id") AS "cancellation",
          p."paymentKind" AS "methodKind", p."methodNameSnapshot" AS "methodName"
        FROM ${tx.table('sale_refunds')} r
        LEFT JOIN ${tx.table('sale_payments')} p
          ON p."idStore" = r."idStore" AND p."id" = COALESCE(r."paymentId", r."originalPaymentId")
        WHERE r."idStore" = :store AND (:ref IS NULL OR r."saleReference" = :ref)
          ${withInternal ? '' : `AND NOT ${isCorrectionRefundSql(tx.table('sale_corrections'), 'r."id"')}`}
        ORDER BY COALESCE(r."confirmedAt", r."cancelledAt", r."requestedAt") DESC
        LIMIT :limit`,
      { store: this.storeId, limit, ref: saleReference ?? null }))
    // Without the corrections table (pending migrations) no refund is internal. Retried in its own
    // transaction: in PostgreSQL the failed statement aborts the first one.
    const rows = await list(Boolean(saleReference)).catch((error: unknown) => {
      if (!isMissingTable(error)) throw error

      return list(true)
    })
    const split = await this.splitRefundMethods(rows.map(row => row.id))

    return rows.map(r => ({
      ...r,
      ...split.get(r.id),
      amountMinor: minor(r.amountMinor),
      cancellation: Number(r.cancellation ?? 0) > 0,
      requestedAt: iso(r.requestedAt) ?? new Date(0).toISOString(),
      confirmedAt: iso(r.confirmedAt),
      cancelledAt: iso(r.cancelledAt)
    }))
  }

  /** Devoluciones que vuelven por varios medios: todos sus nombres, el efectivo primero. Sin la tabla (migración pendiente) no hay ninguna. */
  private async splitRefundMethods (refundIds: string[]): Promise<Map<string, { methodKind: string, methodName: string }>> {
    if (!refundIds.length) return new Map()
    const legs = await this.read(tx => tx.query<{ refundId: string, name: string | null }>(
      `SELECT l."refundId", p."methodNameSnapshot" AS "name" FROM ${tx.table('sale_refund_legs')} l
        INNER JOIN ${tx.table('sale_payments')} p ON p."idStore" = :store AND p."id" = l."originalPaymentId"
        WHERE l."refundId" IN (:refundIds) ORDER BY CASE WHEN p."paymentKind" = 'CASH' THEN 0 ELSE 1 END, p."id"`,
      { store: this.storeId, refundIds })).catch((error: unknown) => {
      if (!isMissingTable(error)) throw error

      return []
    })
    const names = new Map<string, string[]>()

    for (const leg of legs) names.set(leg.refundId, [...names.get(leg.refundId) ?? [], leg.name ?? 'Sin registrar'])

    return new Map([...names].filter(([, list]) => list.length > 1).map(([id, list]) => [id, { methodKind: 'MIXED', methodName: list.join(' + ') }]))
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
      `${await this.saleSelect(tx)} WHERE o."idStore" = :store AND o."stPId" IN (:ids)`,
      { store: this.storeId, ids: [...new Set(saleIds)] })))
  }
}
