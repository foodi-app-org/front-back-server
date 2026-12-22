/**
 * Cancelación de una venta pagada: operación de cancelación + reembolso, con caídas e intercalaciones.
 *
 * Código real ejecutado: `decideTransition`, `fiscalStatusAfter`, `phaseAfterRefund`, `RECOVERABLE_PHASES`
 * (sales_cancellations/domain/cancellation-operation.ts).
 * Transcrito: `ManageSaleCancellationUseCase.request/confirmExternal/withdraw`, `RecoverSaleCancellationUseCase.sweep/resolve`
 * y `SequelizeCancellationOperationRepository.attachRefund/advance/move/discardWithoutRefund/transitionIf`.
 * Cada acción es UNA transacción del código real; los casos de uso que encadenan varias se parten en pasos
 * (`request*`, `confirm*`, `withdraw*`) y `crash` descarta el proceso entre dos pasos.
 *
 * Cotas: una venta, una operación ya adquirida (PREPARED), un reembolso, un proceso por caso de uso.
 * Fuera del modelo: importes, líneas, sesión de caja, nota crédito emitida, pedidos sin pagar.
 */
import {
  type CancellationFiscalStatus, type CancellationOperationPhase, decideTransition, fiscalStatusAfter, phaseAfterRefund, RECOVERABLE_PHASES
} from '../../../src/modules/sales_cancellations/domain/cancellation-operation'

type Refund = 'NONE' | 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
type Step = 'IDLE' | 'CHECKED' | 'DONE'

/** Medio del cobro original; el modelo explora ambos. */
let paymentKind: 'CASH' | 'CARD'
let phase: CancellationOperationPhase = 'PREPARED'
let fiscal: CancellationFiscalStatus = 'NOT_EVALUATED'
/** `refundId` de la operación. */
let linked = false
let refund: Refund = 'NONE'
let requestStep: Step = 'IDLE'
let confirmStep: Step = 'IDLE'
let withdrawStep: Step = 'IDLE'

/** `move`: compare-and-set de fase; devuelve false si lanzaría (CONFLICT). ALREADY no escribe. */
const move = (to: CancellationOperationPhase): boolean => {
  const decision = decideTransition(phase, to)
  if (decision === 'ALREADY') return true
  if (decision !== 'APPLY') return false
  fiscal = fiscalStatusAfter(to, fiscal)
  phase = to
  return true
}

/** `attachRefund`: primer enlace solo desde PREPARED/RECOVERY_REQUIRED. */
const attach = (): void => {
  if (refund === 'NONE') return
  const to = phaseAfterRefund(refund, paymentKind)
  if (!linked && !(RECOVERABLE_PHASES.includes(phase) && decideTransition(phase, to) === 'APPLY')) return // CANCELLATION_PHASE_CONFLICT
  if (move(to)) linked = true
}

/** `advance(op, from, to)`. */
const advance = (from: CancellationOperationPhase, to: CancellationOperationPhase): void => {
  if (decideTransition(phase, to) === 'APPLY' && phase !== from) return
  move(to)
}

// request(): lectura de la operación → motor de reembolsos → enlace.
export function requestCheck () {
  if (requestStep !== 'IDLE') return
  if (phase === 'WITHDRAWN' && !linked) return // CANCELLATION_OPERATION_DISCARDED
  requestStep = 'CHECKED'
}
export function requestRefund () {
  if (requestStep !== 'CHECKED') return
  // `refunds.findByKey` o `refunds.request` (idempotente por clave): el motor bloquea la venta y mueve dinero.
  if (refund === 'NONE') {
    // FV-01: `refundKeyDiscarded` bajo el candado de la venta (el mismo del descarte) → REFUND_CANCELLATION_DISCARDED.
    if (phase === 'WITHDRAWN' && !linked) { requestStep = 'IDLE'; return }
    refund = paymentKind === 'CASH' ? 'COMPLETED' : 'PENDING_EXTERNAL'
  }
  requestStep = 'DONE'
}
export function requestAttach () {
  if (requestStep !== 'DONE') return
  attach()
  requestStep = 'IDLE'
}

// confirmExternal(): lectura → confirmación en el motor → avance de la operación.
export function confirmCheck () {
  if (confirmStep !== 'IDLE' || !linked || phase === 'WITHDRAWN') return
  confirmStep = 'CHECKED'
}
export function confirmRefund () {
  if (confirmStep !== 'CHECKED') return
  if (refund === 'CANCELLED' || refund === 'NONE') { confirmStep = 'IDLE'; return } // el motor rechaza
  refund = 'COMPLETED'
  confirmStep = 'DONE'
}
export function confirmAdvance () {
  if (confirmStep !== 'DONE') return
  advance('PENDING_EXTERNAL', 'OPERATOR_CONFIRMED')
  confirmStep = 'IDLE'
}

// withdraw(): lectura → retiro en el motor → avance de la operación.
export function withdrawCheck () {
  if (withdrawStep !== 'IDLE' || !linked) return
  if (decideTransition(phase, 'WITHDRAWN') === 'CONFLICT' || refund === 'COMPLETED') return
  withdrawStep = 'CHECKED'
}
export function withdrawRefund () {
  if (withdrawStep !== 'CHECKED') return
  if (refund !== 'PENDING_EXTERNAL' && refund !== 'CANCELLED') { withdrawStep = 'IDLE'; return } // el motor rechaza
  refund = 'CANCELLED'
  withdrawStep = 'DONE'
}
export function withdrawAdvance () {
  if (withdrawStep !== 'DONE') return
  advance('PENDING_EXTERNAL', 'WITHDRAWN')
  withdrawStep = 'IDLE'
}

/** El proceso que atendía un caso de uso muere entre dos transacciones. */
export function crash (flow: 'request' | 'confirm' | 'withdraw') {
  if (flow === 'request' && requestStep !== 'IDLE') requestStep = 'IDLE'
  if (flow === 'confirm' && confirmStep !== 'IDLE') confirmStep = 'IDLE'
  if (flow === 'withdraw' && withdrawStep !== 'IDLE') withdrawStep = 'IDLE'
}

/** Barrido automático de operaciones PREPARED sin reembolso enlazado. */
export function sweep () {
  if (phase !== 'PREPARED' || linked) return
  if (refund !== 'NONE') attach()
  else phase = 'RECOVERY_REQUIRED' // transitionIf(['PREPARED'] → RECOVERY_REQUIRED)
}

/** Supervisor: enlaza el reembolso si existe; si no, descarta (misma transacción que bloquea la venta). */
export function resolve () {
  if (linked || !RECOVERABLE_PHASES.includes(phase)) return
  if (refund !== 'NONE') { attach(); return }
  phase = 'WITHDRAWN'
  fiscal = 'NOT_REQUIRED'
}

export function verifyProvider () {
  if (phase !== 'OPERATOR_CONFIRMED') return
  move('PROVIDER_VERIFIED')
}

const moneyMoved = (): boolean => refund === 'COMPLETED' || refund === 'PENDING_EXTERNAL'

/** Una operación descartada (WITHDRAWN sin reembolso) nunca convive con un reembolso que movió o va a mover dinero. */
export const noRefundOnDiscardedOperation = () => !(phase === 'WITHDRAWN' && !linked && moneyMoved())
/** Una fase que afirma dinero devuelto exige el reembolso completado. */
export const settledPhaseHasCompletedRefund = () =>
  !(phase === 'RECORDED_CASH' || phase === 'OPERATOR_CONFIRMED' || phase === 'PROVIDER_VERIFIED') || refund === 'COMPLETED'
/** Operación retirada y enlazada: su reembolso quedó cancelado. */
export const withdrawnOperationHasCancelledRefund = () => !(phase === 'WITHDRAWN' && linked) || refund === 'CANCELLED'
/** La obligación de nota crédito solo nace con dinero efectivamente devuelto. */
export const creditNoteOnlyWithMoneyReturned = () => fiscal !== 'CREDIT_NOTE_PENDING' || refund === 'COMPLETED'
/** Sin obligación fiscal no hay dinero devuelto y cerrado. */
export const noFiscalWaiverWithMoneyReturned = () => !(fiscal === 'NOT_REQUIRED' && refund === 'COMPLETED')
