/**
 * Financial state of ONE sale, derived (never stored) from authoritative facts.
 *
 * Independent dimensions, each with its own source of truth:
 *  - operational order state  → orders_statuses.idStatus (CONCLUIDA stays CONCLUIDA)
 *  - recognized merchandise   → orders_statuses.netTotal (merchandise after discount;
 *                               tip and delivery are not merchandise and are never refunded implicitly)
 *  - refunds                  → sale_refunds (status + amountMinor + confirmedAt)
 *  - money actually moved     → sale_payments (COLLECTION / REFUND), see sales-indicators
 *  - inventory return         → sale_refund_items.disposition + kardex (not used for money state)
 *
 * Money decides the state; units only break the tie for zero-value sales.
 */
export type SaleSettlementState =
  /** Order not concluded yet: no sale for accounting purposes. */
  | 'UNPAID'
  /** Order rejected without any collection (unpaid cancellation). */
  | 'CANCELLED'
  /** Concluded sale with no confirmed refund at the cut-off. */
  | 'PAID'
  /** Some merchandise refunded and confirmed; still an effective sale. */
  | 'PARTIALLY_REFUNDED'
  /** All merchandise refunded and confirmed; history and gross amount are preserved. */
  | 'FULLY_REFUNDED'

export const ORDER_STATE_CONCLUDED = 4
export const ORDER_STATE_REJECTED = 5

export type RefundFact = {
  id?: string
  status: 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
  amountMinor: bigint
  /** Units refunded by this refund, all lines. */
  units: number
  /** ISO-8601; required for COMPLETED. */
  confirmedAt: string | null
  /** ISO-8601; when a pending refund was cancelled (rejected). */
  cancelledAt?: string | null
  requestedAt: string
}

export type SaleFacts = {
  saleId: string
  saleReference: string
  /** order_status_types.state */
  orderState: number
  /** ISO-8601 */
  createdAt: string
  /** Recognized merchandise after discount, in minor units. */
  originalMinor: bigint
  soldUnits: number
  refunds: readonly RefundFact[]
  /** A content correction replaced it: its full refund is internal, not a customer refund. Only `byReferences` resolves it; the other readers leave it undefined. */
  corrected?: boolean
}

export type SaleSettlement = {
  state: SaleSettlementState
  /** A refund request is waiting for external confirmation (transient, not a state). */
  refundPending: boolean
  originalMinor: bigint
  confirmedRefundMinor: bigint
  pendingRefundMinor: bigint
  /** originalMinor − confirmedRefundMinor; 0 for non-sales. */
  netMinor: bigint
  returnedUnits: number
  lastRefundAt: string | null
  /** Data that breaks an invariant; reported, never silently fixed. */
  issues: string[]
}

const before = (iso: string | null | undefined, cutoff: string | undefined): boolean =>
  Boolean(iso) && (cutoff === undefined || Date.parse(String(iso)) < Date.parse(cutoff))

/**
 * Derives the settlement of a sale as of `cutoff` (ISO, exclusive). Without a
 * cut-off the current state is returned. A refund counts once it is COMPLETED
 * and confirmed before the cut-off, so past states can be reconstructed.
 */
export function settleSale (sale: SaleFacts, cutoff?: string): SaleSettlement {
  const issues: string[] = []
  const base = {
    originalMinor: sale.originalMinor,
    confirmedRefundMinor: 0n,
    pendingRefundMinor: 0n,
    returnedUnits: 0,
    lastRefundAt: null as string | null
  }

  if (sale.orderState !== ORDER_STATE_CONCLUDED) {
    return {
      ...base,
      originalMinor: 0n,
      state: sale.orderState === ORDER_STATE_REJECTED ? 'CANCELLED' : 'UNPAID',
      refundPending: false,
      netMinor: 0n,
      issues
    }
  }

  let confirmed = 0n
  let pending = 0n
  let returnedUnits = 0
  let lastRefundAt: string | null = null

  for (const refund of sale.refunds) {
    if (refund.amountMinor < 0n) issues.push('REFUND_NEGATIVE_AMOUNT')
    if (refund.status === 'COMPLETED' && !refund.confirmedAt) issues.push('REFUND_CONFIRMATION_MISSING')
    if (refund.status === 'CANCELLED' && !refund.cancelledAt) {
      // Resolved but undated: report it instead of leaving it pending forever.
      issues.push('REFUND_CANCELLATION_DATE_MISSING')
      continue
    }
    const confirmedByCutoff = refund.status === 'COMPLETED' && before(refund.confirmedAt, cutoff)

    if (confirmedByCutoff) {
      confirmed += refund.amountMinor
      returnedUnits += refund.units
      if (!lastRefundAt || Date.parse(refund.confirmedAt!) > Date.parse(lastRefundAt)) lastRefundAt = refund.confirmedAt
      continue
    }
    // Pending at the cut-off whatever its current status: requested before it and not yet
    // confirmed nor cancelled (an external refund later completed or rejected was pending meanwhile).
    const cancelledByCutoff = refund.status === 'CANCELLED' && before(refund.cancelledAt, cutoff)
    const resolvedAtRequest = refund.status === 'COMPLETED' && refund.confirmedAt === refund.requestedAt

    if (before(refund.requestedAt, cutoff) && !cancelledByCutoff && !resolvedAtRequest) pending += refund.amountMinor
  }
  if (confirmed > sale.originalMinor) issues.push('REFUND_OVERALLOCATED')

  const fully = sale.originalMinor > 0n
    ? confirmed >= sale.originalMinor
    : sale.soldUnits > 0 && returnedUnits >= sale.soldUnits
  const state: SaleSettlementState = fully
    ? 'FULLY_REFUNDED'
    : confirmed > 0n || returnedUnits > 0 ? 'PARTIALLY_REFUNDED' : 'PAID'

  return {
    state,
    refundPending: pending > 0n,
    originalMinor: sale.originalMinor,
    confirmedRefundMinor: confirmed,
    pendingRefundMinor: pending,
    netMinor: sale.originalMinor - confirmed,
    returnedUnits,
    lastRefundAt,
    issues
  }
}

/** A sale counts as an effective sale while it is concluded and not fully refunded. */
export const isEffectiveSale = (settlement: SaleSettlement): boolean =>
  settlement.state === 'PAID' || settlement.state === 'PARTIALLY_REFUNDED'
