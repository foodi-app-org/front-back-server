import { type SaleFacts,settleSale } from './sale-settlement'

/**
 * Financial notifications are a READ MODEL over records that already persist
 * every event (sale_refunds and sale_cancellation_operations). One record state
 * = one notification id, so a notification can never be duplicated or lost,
 * and it is visible only inside its tenant.
 */
export type FinancialActivityKind =
  | 'REFUND_PENDING'
  | 'REFUND_COMPLETED'
  | 'REFUND_REJECTED'
  | 'ORDER_CANCELLED_UNPAID'

export type ActivityRefundRow = {
  id: string
  saleId: string
  saleReference: string
  status: 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
  amountMinor: bigint
  reason: string
  requestedAt: string
  requestedBy: string
  confirmedAt: string | null
  confirmedBy: string | null
  cancelledAt: string | null
  cancelledBy: string | null
  cancelReason: string | null
  /** Paid cancellation that produced this refund, if any. */
  cancellation: boolean
  methodKind: string | null
  methodName: string | null
}
export type ActivityUnpaidCancellationRow = {
  id: string
  saleReference: string
  reason: string
  requestedBy: string
  occurredAt: string
}

export type FinancialActivityItem = {
  /** Stable per record state: re-reads never produce a new notification. */
  id: string
  kind: FinancialActivityKind
  /** Total when the sale ends fully refunded with this refund (money-based). */
  scope: 'TOTAL' | 'PARTIAL' | null
  cancellation: boolean
  saleReference: string
  amountMinor: bigint
  methodKind: string | null
  methodName: string | null
  occurredAt: string
  actorId: string
  reason: string
}

export function buildFinancialActivity (input: {
  refunds: readonly ActivityRefundRow[]
  unpaid: readonly ActivityUnpaidCancellationRow[]
  /** Facts of every sale referenced by `refunds`, to tell total from partial. */
  sales: readonly SaleFacts[]
  limit: number
}): FinancialActivityItem[] {
  const facts = new Map(input.sales.map(s => [s.saleId, s]))
  const items: FinancialActivityItem[] = []

  for (const r of input.refunds) {
    const base = {
      cancellation: r.cancellation,
      saleReference: r.saleReference,
      amountMinor: r.amountMinor,
      methodKind: r.methodKind,
      methodName: r.methodName
    }

    if (r.status === 'COMPLETED' && r.confirmedAt) {
      const sale = facts.get(r.saleId)
      // State right after this refund: cut-off just past its confirmation.
      const after = sale ? settleSale(sale, new Date(Date.parse(r.confirmedAt) + 1).toISOString()) : null

      items.push({ ...base, id: `refund:${r.id}:COMPLETED`, kind: 'REFUND_COMPLETED',
        scope: after?.state === 'FULLY_REFUNDED' ? 'TOTAL' : 'PARTIAL',
        occurredAt: r.confirmedAt, actorId: r.confirmedBy ?? r.requestedBy, reason: r.reason })
    } else if (r.status === 'CANCELLED' && r.cancelledAt) {
      items.push({ ...base, id: `refund:${r.id}:CANCELLED`, kind: 'REFUND_REJECTED', scope: null,
        occurredAt: r.cancelledAt, actorId: r.cancelledBy ?? r.requestedBy, reason: r.cancelReason ?? r.reason })
    } else if (r.status === 'PENDING_EXTERNAL') {
      items.push({ ...base, id: `refund:${r.id}:PENDING`, kind: 'REFUND_PENDING', scope: null,
        occurredAt: r.requestedAt, actorId: r.requestedBy, reason: r.reason })
    }
  }
  for (const c of input.unpaid) {
    items.push({ id: `cancellation:${c.id}`, kind: 'ORDER_CANCELLED_UNPAID', scope: null, cancellation: true,
      saleReference: c.saleReference, amountMinor: 0n, methodKind: null, methodName: null,
      occurredAt: c.occurredAt, actorId: c.requestedBy, reason: c.reason })
  }

  return items
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id))
    .slice(0, input.limit)
}
