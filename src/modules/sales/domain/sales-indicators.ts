import { isEffectiveSale, ORDER_STATE_CONCLUDED, settleSale, type SaleFacts } from './sale-settlement'

/**
 * Single source of truth for sales KPIs. Two perspectives, never mixed:
 *
 * A. Period flows over the half-open interval P = [start, end):
 *      grossSalesAmount  = Σ original_i            for concluded sales created in P
 *      refundAmount      = Σ r_k                   for refunds CONFIRMED in P (any sale origin)
 *      netSalesAmount    = grossSalesAmount − refundAmount   (may be negative)
 *      totalCollected    = Σ settled COLLECTION payments confirmed in P   (money in)
 *      totalRefunded     = Σ settled REFUND payments confirmed in P       (money out)
 *
 * B. Cohort of sales created in P, evaluated at the cut-off T:
 *      grossSalesCount        = |C|
 *      fullyRefundedSalesCount, partiallyRefundedSalesCount  (state at T)
 *      effectiveSalesCount    = |{i ∈ C : state_i(T) ∈ {PAID, PARTIALLY_REFUNDED}}|
 *      effectiveNetAmount     = Σ_{i effective} (original_i − refunds_i(T))
 *      averageTicket          = effectiveNetAmount / effectiveSalesCount  (0 when no effective sales)
 *
 * The ticket uses the cohort, never the period net: the period net may include
 * refunds of earlier sales and would distort the average of today's sales.
 * All money is integer minor units (centavos).
 */
export type MoneyMovement = { direction: 'COLLECTION' | 'REFUND'; amountMinor: bigint }
export type PeriodRefund = { saleId: string; amountMinor: bigint }

export type SalesIndicatorsInput = {
  /** Concluded or rejected orders created in P, with all their refunds. */
  cohort: readonly SaleFacts[]
  /** Completed refunds confirmed in P, regardless of when the sale happened. */
  periodRefunds: readonly PeriodRefund[]
  /** Confirmed money movements in P (sale_payments). */
  movements: readonly MoneyMovement[]
  /**
   * Sales of P without any refund, as totals instead of one fact each (high-volume periods). Their
   * settlement is fixed: concluded → PAID (effective, net = original, no issues); rejected →
   * CANCELLED. `cohort` must then hold only the sales that do have refunds.
   */
  withoutRefunds?: { concludedCount: number; concludedMinor: bigint; rejectedCount: number }
  /** ISO, exclusive. */
  cutoff: string
}

export type SalesIndicators = {
  grossSalesAmountMinor: bigint
  netSalesAmountMinor: bigint
  refundAmountMinor: bigint
  refundCount: number
  grossSalesCount: number
  effectiveSalesCount: number
  cancelledSalesCount: number
  partiallyRefundedSalesCount: number
  fullyRefundedSalesCount: number
  effectiveNetAmountMinor: bigint
  averageTicketMinor: bigint
  totalCollectedMinor: bigint
  totalRefundedMinor: bigint
  pendingRefundAmountMinor: bigint
  issues: string[]
}

/** Integer division rounding half away from zero; defined as 0 for a zero divisor. */
export function divideHalfUp (numerator: bigint, divisor: bigint): bigint {
  if (divisor === 0n) return 0n
  const negative = (numerator < 0n) !== (divisor < 0n)
  const n = numerator < 0n ? -numerator : numerator
  const d = divisor < 0n ? -divisor : divisor
  const q = (n * 2n + d) / (2n * d)
  return negative ? -q : q
}

export function computeSalesIndicators (input: SalesIndicatorsInput): SalesIndicators {
  const out: SalesIndicators = {
    grossSalesAmountMinor: 0n,
    netSalesAmountMinor: 0n,
    refundAmountMinor: 0n,
    refundCount: 0,
    grossSalesCount: 0,
    effectiveSalesCount: 0,
    cancelledSalesCount: 0,
    partiallyRefundedSalesCount: 0,
    fullyRefundedSalesCount: 0,
    effectiveNetAmountMinor: 0n,
    averageTicketMinor: 0n,
    totalCollectedMinor: 0n,
    totalRefundedMinor: 0n,
    pendingRefundAmountMinor: 0n,
    issues: []
  }
  const seen = new Set<string>()
  for (const sale of input.cohort) {
    if (seen.has(sale.saleId)) {
      out.issues.push(`DUPLICATE_SALE:${sale.saleReference}`)
      continue
    }
    seen.add(sale.saleId)
    const settlement = settleSale(sale, input.cutoff)
    out.issues.push(...settlement.issues.map(issue => `${issue}:${sale.saleReference}`))
    if (settlement.state === 'CANCELLED') {
      out.cancelledSalesCount++
      continue
    }
    if (sale.orderState !== ORDER_STATE_CONCLUDED) continue
    out.grossSalesCount++
    out.grossSalesAmountMinor += settlement.originalMinor
    out.pendingRefundAmountMinor += settlement.pendingRefundMinor
    if (settlement.state === 'FULLY_REFUNDED') out.fullyRefundedSalesCount++
    if (settlement.state === 'PARTIALLY_REFUNDED') out.partiallyRefundedSalesCount++
    if (isEffectiveSale(settlement)) {
      out.effectiveSalesCount++
      out.effectiveNetAmountMinor += settlement.netMinor
    }
  }
  if (input.withoutRefunds) {
    const plain = input.withoutRefunds
    out.cancelledSalesCount += plain.rejectedCount
    out.grossSalesCount += plain.concludedCount
    out.grossSalesAmountMinor += plain.concludedMinor
    out.effectiveSalesCount += plain.concludedCount
    out.effectiveNetAmountMinor += plain.concludedMinor
  }
  for (const refund of input.periodRefunds) {
    out.refundAmountMinor += refund.amountMinor
    out.refundCount++
  }
  for (const movement of input.movements) {
    if (movement.direction === 'COLLECTION') out.totalCollectedMinor += movement.amountMinor
    else out.totalRefundedMinor += movement.amountMinor
  }
  out.netSalesAmountMinor = out.grossSalesAmountMinor - out.refundAmountMinor
  out.averageTicketMinor = divideHalfUp(out.effectiveNetAmountMinor, BigInt(out.effectiveSalesCount))

  return out
}
