import { requireRule } from '../../cash_management/domain/services/cash-money'
import { ensure } from './refund-math'

export type RefundCashIneligibleReason = 'NOT_OWNER' | 'NOT_OPEN' | 'INSUFFICIENT' | 'NOT_REPRESENTABLE'
export type RefundCashSessionState = { status: string; openedBy: string }
export type RefundCashMoney = { amountMinor: bigint; unitMinor: bigint; expectedBalanceMinor: bigint }

/**
 * Única regla de elegibilidad de una caja para entregar efectivo de una devolución
 * (la usan settleCash y getRefundCashOptions). Sin money solo evalúa estado y operador.
 * Orden de precedencia = orden de errores de settleCash.
 */
export function refundCashIneligibility(session: RefundCashSessionState, actorId: string,
  money?: RefundCashMoney): RefundCashIneligibleReason | null {
  if (session.status !== 'OPEN') return 'NOT_OPEN'
  if (session.openedBy !== actorId) return 'NOT_OWNER'
  if (!money) return null
  if (money.amountMinor % money.unitMinor !== 0n) return 'NOT_REPRESENTABLE'
  if (money.amountMinor > money.expectedBalanceMinor) return 'INSUFFICIENT'

  return null
}

/** Lanza el error histórico de cada causa (los códigos no cambian para el cliente). */
export function assertRefundCash(session: RefundCashSessionState, actorId: string, money?: RefundCashMoney): void {
  const reason = refundCashIneligibility(session, actorId, money)

  requireRule(reason !== 'NOT_OPEN', 'SESSION_NOT_OPEN', 'La caja no está abierta')
  ensure(reason !== 'NOT_OWNER', 'REFUND_CASH_OPERATOR', 'Solo el operador de la caja puede entregar efectivo')
  ensure(reason !== 'NOT_REPRESENTABLE', 'REFUND_CASH_NOT_REPRESENTABLE',
    'Este reembolso no es representable con las denominaciones de efectivo del turno')
  ensure(reason !== 'INSUFFICIENT', 'REFUND_CASH_INSUFFICIENT',
    'No hay saldo esperado suficiente en esta caja para el reembolso')
}

/**
 * Saldo visible solo al operador de la caja y fuera de conteo ciego (misma regla que sessionView
 * en cash.resolver para el propio operador). Si no, la opción solo dice si alcanza (`sufficient`). No es
 * ciego: `sufficient` (y REFUND_CASH_INSUFFICIENT de settleCash) responden «saldo ≥ monto», así que variando
 * el monto se estima el saldo por búsqueda binaria. Es una decisión de negocio pendiente
 * (docs/audits/refunds-pending-decisions.md, punto 7).
 */
export function revealRefundCashBalance(owner: boolean, blindCountRequired: boolean, enforceBlindCount: boolean): boolean {
  return owner && (!enforceBlindCount || !blindCountRequired)
}
