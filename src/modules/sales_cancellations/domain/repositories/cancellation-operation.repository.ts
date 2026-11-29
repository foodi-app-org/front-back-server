import type { CancellationOperation, NewCancellationOperation, CancellationOperationPhase } from '../cancellation-operation'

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
   * Under the sale lock shared with the refund engine: marks a recoverable operation WITHDRAWN only if
   * no refund exists for its internal key. Returns false when a refund exists (it must be linked instead).
   */
  discardWithoutRefund(operationId: string, actorId: string, reason: string): Promise<boolean>
  acquire(input: NewCancellationOperation): Promise<CancellationOperation>
  attachRefund(operationId: string, refundId: string, phase: CancellationOperationPhase, actorId: string): Promise<void>
  updatePhase(operationId: string, phase: CancellationOperationPhase, actorId: string, reason: string, externalReference?: string | null): Promise<void>
  /** Atomically verify no collection/refund or unresolved stock and mark an unpaid order RECHAZADA. */
  rejectUnpaidOrder(input: NewCancellationOperation): Promise<CancellationOperation>
}
