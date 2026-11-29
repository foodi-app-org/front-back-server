import { minor, type SaleSettlement } from 'exact-cart-totals'
import { collectionConcept } from './chart'
import { AccountingError, businessDate, credit, debit, type EntryDraft } from './journal'

/**
 * Pure posting rules: an operation in, a balanced draft out.
 * They never touch storage and never decide amounts on their own: every figure
 * comes from the persisted financial record of the operation.
 */

export interface PaymentFacts {
  id: string
  saleId: string
  sessionId: string
  paymentKind: string
  direction: 'COLLECTION' | 'REFUND'
  amountAppliedMinor: string
  settlementAmountMinor: string
  roundingDeltaMinor: string
  actorId: string
  confirmedAt: string
}

const big = (value: string | null | undefined): bigint => BigInt(value ?? '0')
const settlementMinor = (value: string | null | undefined): bigint => value == null ? 0n : minor(value)

/**
 * Sale collection. The payment is the single source of the sale's revenue entry
 * (its SALE_CASH movement is not posted again).
 *
 *   Dr Collection account (cash / pending settlement)   settled amount
 *   Dr|Cr Cash rounding                                 settled - applied
 *   Cr Sales revenue                                    merchandise net
 *   Cr Tips payable                                     tip (belongs to staff)
 *   Cr Delivery revenue                                 merchant's own delivery
 *   Cr Third-party payable                              delivery collected for others
 *   Cr Unclassified charges                             legacy charge of unknown owner
 */
export function saleCollectionEntry (payment: PaymentFacts, settlement: SaleSettlement): EntryDraft {
  if (payment.direction !== 'COLLECTION') throw new AccountingError('ACCOUNTING_WRONG_DIRECTION', 'No es un cobro')
  const applied = big(payment.amountAppliedMinor)
  const settled = big(payment.settlementAmountMinor)
  const checkout = settlementMinor(settlement.checkoutTotal)
  if (checkout !== applied) {
    throw new AccountingError('ACCOUNTING_SETTLEMENT_MISMATCH', 'El desglose de la venta no coincide con el pago aplicado')
  }
  const dims = { paymentId: payment.id, saleId: payment.saleId, sessionId: payment.sessionId }
  const posCharge = settlementMinor(settlement.posCharge)
  const classified = settlement.classification === 'CLASSIFIED'
  // deliveryRevenue is the merchant's OWN delivery income. settlement.merchantRevenue is
  // the merchant's TOTAL revenue (merchandise + own delivery) and must not be used here.
  const deliveryRevenue = classified ? settlementMinor(settlement.deliveryRevenue) : 0n
  const thirdParty = classified ? settlementMinor(settlement.thirdPartyPayable) : 0n
  if (classified && deliveryRevenue + thirdParty !== posCharge) {
    throw new AccountingError('ACCOUNTING_DELIVERY_SPLIT', 'El cargo de domicilio no cuadra con su distribución')
  }
  return {
    sourceType: 'SALE_PAYMENT',
    sourceId: payment.id,
    accountingDate: businessDate(payment.confirmedAt),
    description: 'Venta cobrada',
    createdBy: payment.actorId,
    lines: [
      debit(collectionConcept(payment.paymentKind), settled, dims),
      // Cash rounding DOWN makes settled < applied: the store absorbs the difference.
      debit('CASH_ROUNDING', applied - settled, dims),
      credit('SALES_REVENUE', settlementMinor(settlement.merchandiseNet), dims),
      credit('TIPS_PAYABLE', settlementMinor(settlement.tip), dims),
      credit('DELIVERY_REVENUE', deliveryRevenue, dims),
      credit('THIRD_PARTY_PAYABLE', thirdParty, dims),
      // Never infer who owns a legacy charge: park it until someone classifies it.
      credit('UNCLASSIFIED_CHARGES', classified ? 0n : posCharge, dims)
    ]
  }
}

/**
 * Confirmed refund. The refund engine only returns merchandise (never tips or
 * delivery implicitly), so it reverses revenue through Sales returns.
 *
 *   Dr Sales returns
 *   Cr Collection account (cash / pending settlement)
 */
export function refundEntry (payment: PaymentFacts): EntryDraft {
  if (payment.direction !== 'REFUND') throw new AccountingError('ACCOUNTING_WRONG_DIRECTION', 'No es una devolución')
  const amount = big(payment.settlementAmountMinor)
  const dims = { paymentId: payment.id, saleId: payment.saleId, sessionId: payment.sessionId }
  return {
    sourceType: 'REFUND_PAYMENT',
    sourceId: payment.id,
    accountingDate: businessDate(payment.confirmedAt),
    description: 'Devolución de venta',
    createdBy: payment.actorId,
    lines: [
      debit('SALES_RETURNS', amount, dims),
      credit(collectionConcept(payment.paymentKind), amount, dims)
    ]
  }
}

export interface MovementFacts {
  id: string
  sessionId: string
  registerId?: string | null
  type: string
  direction: 'IN' | 'OUT'
  amountMinor: string
  paymentId?: string | null
  actorId: string
  createdAt: string
  reason?: string | null
}

/** Counterpart of a cash movement that is not tied to a payment. */
const MOVEMENT_COUNTERPART = {
  // Cash brought in or taken out without a sale: a transfer, never income or expense.
  MANUAL_IN: 'CASH_IN_TRANSIT',
  MANUAL_OUT: 'CASH_IN_TRANSIT',
  EXPENSE: 'OPERATING_EXPENSES',
  // Settles an obligation; it is not an expense of the period.
  SUPPLIER_PAYMENT: 'ACCOUNTS_PAYABLE',
  // Pays delivery money that was collected on behalf of a third party.
  DELIVERY_PAYOUT: 'THIRD_PARTY_PAYABLE',
  // Security drops and end-of-shift transfers move cash to the safe; nothing is lost.
  CASH_DROP: 'CASH_SAFE',
  CLOSING_TRANSFER: 'CASH_SAFE'
} as const

/**
 * Cash movement without a payment. Movements linked to a payment (SALE_CASH,
 * REFUND_CASH) return null: the payment entry already accounts for them.
 * REVERSAL is handled by reversing the original entry, not here.
 */
export function cashMovementEntry (movement: MovementFacts): EntryDraft | null {
  if (movement.paymentId) return null
  if (movement.type === 'REVERSAL') return null
  const counterpart = MOVEMENT_COUNTERPART[movement.type as keyof typeof MOVEMENT_COUNTERPART]
  if (!counterpart) throw new AccountingError('ACCOUNTING_UNMAPPED_MOVEMENT', `Movimiento sin regla contable: ${movement.type}`)
  const amount = big(movement.amountMinor)
  const signed = movement.direction === 'IN' ? amount : -amount
  const dims = { movementId: movement.id, sessionId: movement.sessionId, registerId: movement.registerId ?? null }
  return {
    sourceType: 'CASH_MOVEMENT',
    sourceId: movement.id,
    accountingDate: businessDate(movement.createdAt),
    description: movementDescription(movement.type),
    createdBy: movement.actorId,
    lines: [
      debit('COLLECTION_CASH', signed, { ...dims, memo: movement.reason ?? null }),
      credit(counterpart, signed, dims)
    ]
  }
}

const movementDescription = (type: string): string => ({
  MANUAL_IN: 'Ingreso de efectivo a caja',
  MANUAL_OUT: 'Retiro de efectivo de caja',
  EXPENSE: 'Gasto pagado en efectivo',
  SUPPLIER_PAYMENT: 'Pago a proveedor en efectivo',
  DELIVERY_PAYOUT: 'Pago de domicilio a tercero',
  CASH_DROP: 'Retiro de seguridad a caja fuerte',
  CLOSING_TRANSFER: 'Traslado de efectivo al cierre'
} as Record<string, string>)[type] ?? 'Movimiento de caja'

export interface OpeningFacts {
  sessionId: string
  registerId: string
  source: 'PREVIOUS_SESSION' | 'TREASURY' | 'OTHER_DOCUMENTED'
  openingMinor: string
  /** Counted - retained by the previous session (PREVIOUS_SESSION only). */
  openingVarianceMinor: string | null
  actorId: string
  openedAt: string
}

/**
 * Opening a session is never income. What it means depends on where the cash came from:
 * - PREVIOUS_SESSION: the cash never left the drawer; only a count difference is recorded.
 * - TREASURY: cash moves from the safe into the drawer.
 * - OTHER_DOCUMENTED: cash arrives through a documented transfer.
 */
export function openingEntry (opening: OpeningFacts): EntryDraft | null {
  const dims = { sessionId: opening.sessionId, registerId: opening.registerId }
  const base = {
    sourceType: 'CASH_OPENING' as const,
    sourceId: opening.sessionId,
    accountingDate: businessDate(opening.openedAt),
    createdBy: opening.actorId
  }
  if (opening.source === 'PREVIOUS_SESSION') {
    const variance = big(opening.openingVarianceMinor)
    if (variance === 0n) return null
    return {
      ...base,
      description: 'Diferencia de conteo en la apertura',
      lines: [debit('COLLECTION_CASH', variance, dims), credit('CASH_OVER_SHORT', variance, dims)]
    }
  }
  const amount = big(opening.openingMinor)
  if (amount === 0n) return null
  const counterpart = opening.source === 'TREASURY' ? 'CASH_SAFE' : 'CASH_IN_TRANSIT'
  return {
    ...base,
    description: opening.source === 'TREASURY' ? 'Base de caja desde tesorería' : 'Base de caja por traslado documentado',
    lines: [debit('COLLECTION_CASH', amount, dims), credit(counterpart, amount, dims)]
  }
}

export interface ClosingFacts {
  sessionId: string
  registerId: string
  /** Counted - expected. Negative is a shortage. */
  varianceMinor: string
  actorId: string
  closedAt: string
}

/**
 * Recognizes an approved closing difference. Called only when the session is
 * finalized, i.e. after the count and any required approval.
 *   Shortage: Dr Cash over/short, Cr Cash.   Surplus: the opposite.
 */
export function closingVarianceEntry (closing: ClosingFacts): EntryDraft | null {
  const variance = big(closing.varianceMinor)
  if (variance === 0n) return null
  const dims = { sessionId: closing.sessionId, registerId: closing.registerId }
  return {
    sourceType: 'CASH_CLOSING_VARIANCE',
    sourceId: closing.sessionId,
    accountingDate: businessDate(closing.closedAt),
    description: variance < 0n ? 'Faltante de caja aprobado al cierre' : 'Sobrante de caja aprobado al cierre',
    createdBy: closing.actorId,
    lines: [debit('COLLECTION_CASH', variance, dims), credit('CASH_OVER_SHORT', variance, dims)]
  }
}
