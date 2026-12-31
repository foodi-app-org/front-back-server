import { createHash } from 'node:crypto'

import { CancellationError, mandatoryText } from './cancellation.policy'
import type { CancellationDisposition,CancelSaleInput } from './cancellation.types'

export type CancellationOperationKind = 'PAID_REFUND' | 'UNPAID_ORDER' | 'MANUAL_REVIEW'
export type CancellationOperationPhase = 'PREPARED' | 'PENDING_EXTERNAL' | 'RECORDED_CASH' |
  'OPERATOR_CONFIRMED' | 'PROVIDER_VERIFIED' | 'ORDER_REJECTED' | 'NEEDS_REVIEW' | 'WITHDRAWN' | 'RECOVERY_REQUIRED'
export type CancellationFiscalStatus = 'NOT_EVALUATED' | 'NOT_REQUIRED' | 'CREDIT_NOTE_PENDING' | 'CREDIT_NOTE_ISSUED'

export const CANCELLATION_KINDS: readonly CancellationOperationKind[] = ['PAID_REFUND', 'UNPAID_ORDER', 'MANUAL_REVIEW']
export const CANCELLATION_FISCAL_STATUSES: readonly CancellationFiscalStatus[] =
  ['NOT_EVALUATED', 'NOT_REQUIRED', 'CREDIT_NOTE_PENDING', 'CREDIT_NOTE_ISSUED']

/**
 * Única máquina de estados de la operación. Las fases finales no tienen salida: ninguna escritura
 * (enlace tardío, reintento, confirmación repetida) puede devolver una operación cerrada a una fase anterior.
 */
export const CANCELLATION_TRANSITIONS: Readonly<Record<CancellationOperationPhase, readonly CancellationOperationPhase[]>> = {
  PREPARED: ['PENDING_EXTERNAL', 'RECORDED_CASH', 'OPERATOR_CONFIRMED', 'WITHDRAWN', 'RECOVERY_REQUIRED', 'ORDER_REJECTED'],
  RECOVERY_REQUIRED: ['PENDING_EXTERNAL', 'RECORDED_CASH', 'OPERATOR_CONFIRMED', 'WITHDRAWN'],
  PENDING_EXTERNAL: ['OPERATOR_CONFIRMED', 'WITHDRAWN'],
  OPERATOR_CONFIRMED: ['PROVIDER_VERIFIED'],
  // Una revisión manual no mueve dinero ni inventario: un supervisor puede cerrarla (closeManualReview).
  NEEDS_REVIEW: ['WITHDRAWN'],
  RECORDED_CASH: [],
  PROVIDER_VERIFIED: [],
  ORDER_REJECTED: [],
  WITHDRAWN: []
}
export const CANCELLATION_PHASES = Object.keys(CANCELLATION_TRANSITIONS) as CancellationOperationPhase[]

/** `to` es alcanzable desde `from` (o es la misma fase): el estado actual ya incluye ese paso. */
function reaches(from: CancellationOperationPhase, to: CancellationOperationPhase): boolean {
  const seen = new Set<CancellationOperationPhase>()
  const queue: CancellationOperationPhase[] = [from]

  while (queue.length) {
    const phase = queue.shift()!

    if (phase === to) return true
    if (seen.has(phase)) continue
    seen.add(phase)
    queue.push(...CANCELLATION_TRANSITIONS[phase])
  }

  return false
}

/**
 * Decide un cambio de fase:
 * - APPLY: transición permitida;
 * - ALREADY: la operación ya está en `to` o más adelante en el mismo camino (reintento o lectura tardía);
 * - CONFLICT: cualquier otro caso (p. ej. retirar algo ya confirmado o reabrir una fase final).
 */
export function decideTransition(current: CancellationOperationPhase, to: CancellationOperationPhase): 'APPLY' | 'ALREADY' | 'CONFLICT' {
  if (current === to) return 'ALREADY'
  if (CANCELLATION_TRANSITIONS[current].includes(to)) return 'APPLY'

  return reaches(to, current) ? 'ALREADY' : 'CONFLICT'
}

/** Fiscal: al cerrar financieramente nace la obligación de nota crédito; sin dinero movido no aplica. */
export function fiscalStatusAfter(phase: CancellationOperationPhase, current: CancellationFiscalStatus): CancellationFiscalStatus {
  if (current === 'CREDIT_NOTE_ISSUED' || current === 'CREDIT_NOTE_PENDING') return current
  if (phase === 'RECORDED_CASH' || phase === 'PROVIDER_VERIFIED') return 'CREDIT_NOTE_PENDING'
  if (phase === 'WITHDRAWN' || phase === 'ORDER_REJECTED') return 'NOT_REQUIRED'

  return current
}
export const CREDIT_NOTE_REQUIRED_EVENT = 'SALE_CANCELLATION_CREDIT_NOTE_REQUIRED'

/** This record, NOT user-controllable refund reason/key prefixes, is the source of cancellation identity. */
export interface CancellationOperation {
  id: string
  idStore: string
  saleId: string
  saleReference: string
  kind: CancellationOperationKind
  phase: CancellationOperationPhase
  idempotencyKey: string
  requestHash: string
  refundKey: string | null
  refundId: string | null
  reason: string
  requestedBy: string
  requestedAt: string
  updatedAt: string
  externalReference: string | null
  fiscalDocumentReference: string | null
  fiscalStatus: CancellationFiscalStatus
  fiscalIssuedAt: string | null
  fiscalIssuedBy: string | null
  providerVerified: boolean
  providerReference: string | null
  providerAmountMinor: string | null
  providerSettledAt: string | null
  providerVerifiedBy: string | null
  providerVerifiedAt: string | null
}
export interface NewCancellationOperation {
  saleId: string; saleReference: string; kind: CancellationOperationKind
  idempotencyKey: string; requestHash: string; reason: string; requestedBy: string
}

export function canonicalLineDispositions(items: CancelSaleInput['lineDispositions']):
  Array<{ shoppingCartId: string; disposition: CancellationDisposition }> {
  const out = (items ?? []).map(i => ({
    shoppingCartId: mandatoryText(i.shoppingCartId, 'Línea', 100),
    disposition: i.disposition
  }))
  const ids = new Set<string>()

  for (const item of out) {
    if (!['RESTOCK', 'DAMAGED', 'NO_STOCK'].includes(item.disposition) || ids.has(item.shoppingCartId)) {
      throw new CancellationError('CANCELLATION_LINES_DUPLICATED_OR_INVALID', 'Las líneas deben ser únicas y tener disposición válida')
    }
    ids.add(item.shoppingCartId)
  }

  return out.sort((a,b) => a.shoppingCartId.localeCompare(b.shoppingCartId))
}
/** Immutable digest of the complete user request and actor; replay must be byte-equivalent after canonicalization. */
export function requestFingerprint(input: CancelSaleInput, actorId: string): string {
  return createHash('sha256').update(JSON.stringify({
    actorId,
    reference: mandatoryText(input.saleReference,'Venta',100),
    reason: mandatoryText(input.reason,'Motivo',970),
    disposition: input.disposition,
    cashSessionId: input.cashSessionId ?? null,
    lineDispositions: canonicalLineDispositions(input.lineDispositions),
    // Solo si viene: las operaciones previas (sin cargos conservados) mantienen su hash.
    ...(input.retainedChargesMinor != null ? { retainedChargesMinor: input.retainedChargesMinor } : {})
  })).digest('hex')
}

/** Phase an operation reaches once its refund exists, derived from the refund and the collected payment kind. */
export function phaseAfterRefund(refundStatus: string, paymentKind: string | null | undefined): CancellationOperationPhase {
  if (refundStatus === 'COMPLETED') return paymentKind === 'CASH' ? 'RECORDED_CASH' : 'OPERATOR_CONFIRMED'

  return refundStatus === 'PENDING_EXTERNAL' ? 'PENDING_EXTERNAL' : 'WITHDRAWN'
}

/** Medio que decide el cierre: si algo volvió por un medio electrónico, falta que el proveedor lo acredite. */
export function refundedKind(refund: { legs?: ReadonlyArray<{ paymentKind: string }> }, payments: ReadonlyArray<{ kind: string, direction: string, status: string }>): string | undefined {
  return refund.legs?.length ? refund.legs.find(leg => leg.paymentKind !== 'CASH')?.paymentKind ?? 'CASH'
    : payments.find(payment => payment.direction === 'COLLECTION' && payment.status === 'CONFIRMED')?.kind
}

/** Phases in which a paid cancellation may be stuck between "operation prepared" and "refund linked". */
export const RECOVERABLE_PHASES: readonly CancellationOperationPhase[] = ['PREPARED', 'RECOVERY_REQUIRED']
