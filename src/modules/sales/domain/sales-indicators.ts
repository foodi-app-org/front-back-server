import {
 isEffectiveSale, ORDER_STATE_CONCLUDED, type SaleFacts,settleSale
} from './sale-settlement'

/**
 * Single source of truth for sales KPIs. Two perspectives, never mixed:
 *
 * A. Period flows over the half-open interval P = [start, end):
 *      grossSalesAmount  = Σ original_i            for concluded sales created in P
 *      refundAmount      = Σ r_k                   for refunds CONFIRMED in P (any sale origin)
 *      netSalesAmount    = grossSalesAmount − refundAmount   (may be negative)
 *    A content correction made in P replaces the previous version of a sale: that version leaves the gross
 *    amount and count on the correction date and its internal refund is not a customer refund. The sale
 *    counts once, with its final value, and the net is the same as before.
 *      correctionsAmount = Σ (new_k − replaced_k)  for corrections made in P (already inside the gross)
 *      totalCollected    = Σ settled COLLECTION payments confirmed in P   (money in)
 *      totalRefunded     = Σ settled REFUND payments confirmed in P       (money out)
 *
 * B. Cohort of sales created in P, evaluated at the cut-off T:
 *      grossSalesCount        = |C|
 *      fullyRefundedSalesCount, partiallyRefundedSalesCount  (state at T)
 *      effectiveSalesCount    = |{i ∈ C : state_i(T) ∈ {PAID, PARTIALLY_REFUNDED}}|
 *      effectiveNetAmount     = Σ_{i effective} (original_i − refunds_i(T))
 *      averageTicket          = net / count of the effective sales of C, without the ones a correction replaced
 *                               (0 when there are none; corrections of sales outside C do not count here)
 *    Corrections follow the gross rule: the replaced version stays effective in its own period and
 *    leaves the count and the net on the correction date, so days still add up to the period.
 *
 * The ticket uses the cohort, never the period net: the period net may include
 * refunds of earlier sales and would distort the average of today's sales.
 * All money is integer minor units (centavos).
 */
export type MoneyMovement = { direction: 'COLLECTION' | 'REFUND'; amountMinor: bigint }
export type PeriodRefund = { saleId: string; amountMinor: bigint }

/** Content correction applied in P. `amountMinor`: replaced version; `newMinor`: version in force. */
export type PeriodCorrectionFact = { saleId: string; amountMinor: bigint; newMinor: bigint }

export type SalesIndicatorsInput = {
  /** Concluded or rejected orders created in P, with all their refunds. */
  cohort: readonly SaleFacts[]
  /** Completed refunds confirmed in P, regardless of when the sale happened. Without the internal ones of `corrections`. */
  periodRefunds: readonly PeriodRefund[]
  /** Confirmed money movements in P (sale_payments). */
  movements: readonly MoneyMovement[]
  corrections?: readonly PeriodCorrectionFact[]
  /** Internal refunds of corrections, whenever applied: they do not change the state of the sale. */
  correctionRefundIds?: ReadonlySet<string>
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
  correctedSalesCount: number
  correctionsAmountMinor: bigint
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
    correctedSalesCount: 0,
    correctionsAmountMinor: 0n,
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
    const internal = input.correctionRefundIds
    const facts = internal?.size
      ? { ...sale, refunds: sale.refunds.filter(refund => refund.id === undefined || !internal.has(refund.id)) }
      : sale
    const settlement = settleSale(facts, input.cutoff)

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
  // The ticket only looks at the sales of the period: undoing a sale from another day must not distort today's.
  let ticketCount = out.effectiveSalesCount
  let ticketMinor = out.effectiveNetAmountMinor

  for (const correction of input.corrections ?? []) {
    if (seen.has(correction.saleId)) {
      ticketCount--
      ticketMinor -= correction.amountMinor
    }
    out.grossSalesCount--
    out.grossSalesAmountMinor -= correction.amountMinor
    out.effectiveSalesCount--
    out.effectiveNetAmountMinor -= correction.amountMinor
    out.correctedSalesCount++
    out.correctionsAmountMinor += correction.newMinor - correction.amountMinor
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
  out.averageTicketMinor = divideHalfUp(ticketMinor, BigInt(ticketCount))

  return out
}
