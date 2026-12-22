import type { CancellationOperation } from '../../domain/cancellation-operation'
import { phaseAfterRefund, RECOVERABLE_PHASES } from '../../domain/cancellation-operation'
import { assertCancellation, mandatoryText } from '../../domain/cancellation.policy'
import type { CancellationRefund } from '../../domain/cancellation.types'
import type { CancellationReadRepository } from '../../domain/repositories/cancellation.repository'
import type { CancellationOperationRepository } from '../../domain/repositories/cancellation-operation.repository'
import type { CancellationRefundGateway } from '../../domain/repositories/refund-gateway'

export type CancellationRecoveryOutcome = 'LINKED' | 'DISCARDED'

export interface RecoverCancellationInput { operationId: string; reason: string }

export interface CancellationSweepResult { inspected: number; linked: number; flagged: number; failed: number }

/** Default age after which a PREPARED paid cancellation is considered abandoned. */
export const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000
const SWEEP_BATCH = 50

/**
 * Recovers paid cancellations left between "operation prepared" and "refund linked"
 * (process crash, lost connection). It never asks the refund engine for money:
 *  - if the refund exists under the operation's internal key, it is linked;
 *  - otherwise the sweep flags it RECOVERY_REQUIRED and a supervisor may discard it,
 *    which frees the sale for a new cancellation.
 */
export class RecoverSaleCancellationUseCase {
  constructor (
    private readonly sales: CancellationReadRepository,
    private readonly refunds: CancellationRefundGateway,
    private readonly operations: CancellationOperationRepository,
    private readonly actor: { id: string; storeId: string }
  ) {
    assertCancellation(Boolean(actor.id) && sales.storeId === actor.storeId && operations.storeId === actor.storeId,
      'CANCELLATION_FORBIDDEN', 'Operador o comercio inválido')
  }

  /** Background pass: links refunds that exist and flags the rest for a supervisor. */
  async sweep (now: Date = new Date(), staleAfterMs: number = DEFAULT_STALE_AFTER_MS): Promise<CancellationSweepResult> {
    const before = new Date(now.getTime() - staleAfterMs).toISOString()
    const stale = await this.operations.stalePrepared(before, SWEEP_BATCH)
    const result: CancellationSweepResult = { inspected: stale.length, linked: 0, flagged: 0, failed: 0 }
    for (const op of stale) {
      try {
        const refund = await this.refundOf(op)
        if (refund) {
          await this.link(op, refund, 'Recuperación automática: reembolso existente enlazado')
          result.linked++
        } else if (await this.operations.transitionIf(op.id, ['PREPARED'], 'RECOVERY_REQUIRED', this.actor.id,
          'Recuperación automática: sin reembolso tras el tiempo límite; requiere supervisor')) {
          result.flagged++
        }
      } catch (error) {
        result.failed++
        console.error('[sales_cancellations] recovery sweep failed', {
          operationId: op.id, error: error instanceof Error ? error.message : 'unknown'
        })
      }
    }

    return result
  }

  /** Supervisor action: link the refund if it exists, otherwise discard the stuck operation; also closes a manual review. */
  async resolve (input: RecoverCancellationInput): Promise<{ outcome: CancellationRecoveryOutcome; operation: CancellationOperation }> {
    const operationId = mandatoryText(input.operationId, 'Operación', 100)
    const reason = mandatoryText(input.reason, 'Motivo', 970)
    const op = await this.operations.byId(operationId)
    assertCancellation(op !== null, 'CANCELLATION_NOT_FOUND', 'Operación no encontrada')
    // Manual review: nothing was ever charged back or restocked by it; closing it frees the sale.
    if (op!.kind === 'MANUAL_REVIEW') {
      await this.operations.closeManualReview(op!.id, this.actor.id, 'Revisión cerrada por supervisor: ' + reason)

      return { outcome: 'DISCARDED', operation: (await this.operations.byId(operationId))! }
    }
    assertCancellation(op!.kind === 'PAID_REFUND' && op!.refundId === null && RECOVERABLE_PHASES.includes(op!.phase),
      'CANCELLATION_NOT_RECOVERABLE', 'La cancelación no está atascada')

    const existing = await this.refundOf(op!)
    if (existing) {
      await this.link(op!, existing, 'Recuperada por supervisor: ' + reason)

      return { outcome: 'LINKED', operation: (await this.operations.byId(operationId))! }
    }
    if (await this.operations.discardWithoutRefund(op!.id, this.actor.id, 'Descartada por supervisor: ' + reason)) {
      return { outcome: 'DISCARDED', operation: (await this.operations.byId(operationId))! }
    }
    // The refund was committed while we were checking: link it, never discard money that moved.
    const late = await this.refundOf(op!)
    assertCancellation(late !== null, 'CANCELLATION_RECOVERY_CONFLICT', 'Estado del reembolso inconsistente; reintenta')
    await this.link(op!, late!, 'Recuperada por supervisor: ' + reason)

    return { outcome: 'LINKED', operation: (await this.operations.byId(operationId))! }
  }

  private async refundOf (op: CancellationOperation): Promise<CancellationRefund | null> {
    assertCancellation(Boolean(op.refundKey), 'CANCELLATION_REFUND_KEY_MISSING', 'Falta identidad interna del reembolso')
    const refund = await this.refunds.findByKey(op.refundKey!)
    if (!refund) return null
    // Identity is checked against the ORIGINAL requester, not the supervisor resolving it.
    assertCancellation(refund.idempotencyKey === op.refundKey && refund.saleId === op.saleId &&
      refund.saleReference === op.saleReference && refund.requestedBy === op.requestedBy,
    'CANCELLATION_REFUND_IDENTITY_CONFLICT', 'Reembolso y operación no corresponden')

    return refund
  }

  private async link (op: CancellationOperation, refund: CancellationRefund, reason: string): Promise<void> {
    const snapshot = await this.sales.inspectSale(op.saleReference)
    const paymentKind = snapshot.payments.find(p => p.direction === 'COLLECTION' && p.status === 'CONFIRMED')?.kind
    await this.operations.attachRefund(op.id, refund.id, phaseAfterRefund(refund.status, paymentKind), this.actor.id)
    console.info('[sales_cancellations] operation recovered', { operationId: op.id, refundId: refund.id, reason })
  }
}
