import type { CancellationOperation, NewCancellationOperation, CancellationOperationPhase } from '../cancellation-operation'

export interface ProviderSettlementEvidence { reference: string; amountMinor: string; settledAt: string }
/** Reserves the refund's credit note for an external document. `transaction` is the unit of work of the caller. */
export type ExternalNoteClaim = (refundId: string, saleReference: string, transaction: unknown) => Promise<boolean>
export interface CreditNoteEvidence { reference: string; issuedAt: string }

export interface CancellationOperationRepository {
  readonly storeId: string
  bySaleId(saleId: string): Promise<CancellationOperation[]>
  byRefundId(refundId: string): Promise<CancellationOperation | null>
  byKey(key: string): Promise<CancellationOperation | null>
  byId(operationId: string): Promise<CancellationOperation | null>
  /** Paid cancellations still PREPARED whose last update is older than `before` (ISO). */
  stalePrepared(before: string, limit: number): Promise<CancellationOperation[]>
  /** Compare-and-set: changes the phase only while the operation is still in one of `from`. */
  transitionIf(operationId: string, from: readonly CancellationOperationPhase[], to: CancellationOperationPhase,
    actorId: string, reason: string): Promise<boolean>
  /**
   * Under the same sale lock: closes a manual review (NEEDS_REVIEW → WITHDRAWN) and frees the sale. Rejected when
   * the sale has a refund requested or paid since the review was opened: that money/stock is not "no effect".
   */
  closeManualReview(operationId: string, actorId: string, reason: string): Promise<void>
  /**
   * Under the sale lock shared with the refund engine: marks a recoverable operation WITHDRAWN only if
   * no refund exists for its internal key. Returns false when a refund exists (it must be linked instead).
   */
  discardWithoutRefund(operationId: string, actorId: string, reason: string): Promise<boolean>
  acquire(input: NewCancellationOperation): Promise<CancellationOperation>
  /** First link only from PREPARED/RECOVERY_REQUIRED; a replay never moves a phase backwards. */
  attachRefund(operationId: string, refundId: string, phase: CancellationOperationPhase, actorId: string): Promise<void>
  /**
   * Compare-and-set under the sale lock: applies `to` only from one of `from`. Returns false when the
   * operation already is in `to` or beyond (replay); throws CANCELLATION_PHASE_CONFLICT otherwise.
   * Closing phases (RECORDED_CASH/PROVIDER_VERIFIED) create the credit-note obligation + outbox event.
   */
  advance(operationId: string, from: readonly CancellationOperationPhase[], to: CancellationOperationPhase,
    actorId: string, reason: string, externalReference?: string | null): Promise<boolean>
  /** OPERATOR_CONFIRMED → PROVIDER_VERIFIED by someone other than the confirmer; same evidence replays. */
  /** allowSameActor: SUPERADMIN (store owner) may reconcile a refund they confirmed. */
  verifyProviderSettlement(operationId: string, evidence: ProviderSettlementEvidence, actorId: string, allowSameActor?: boolean): Promise<boolean>
  /**
   * CREDIT_NOTE_PENDING → CREDIT_NOTE_ISSUED; the same reference replays, another one conflicts. `claim` runs in the same
   * transaction for a note registered by a person: false means the system issues it, and nothing is written.
   */
  registerCreditNote(operationId: string, evidence: CreditNoteEvidence, actorId: string, claim?: ExternalNoteClaim): Promise<boolean>
  /** Operations that still need a person: stuck, pending provider, pending verification or credit note. */
  followUps(limit: number): Promise<CancellationOperation[]>
  /** Atomically verify no collection/refund or unresolved stock and mark an unpaid order RECHAZADA. */
  rejectUnpaidOrder(input: NewCancellationOperation): Promise<CancellationOperation>
}
