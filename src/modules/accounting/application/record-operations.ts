import type { SaleSettlement } from 'exact-cart-totals'
import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { businessDate, type EntryDraft } from '../domain/journal'
import {
  cashMovementEntry, closingVarianceEntry, openingEntry, refundEntry, saleCollectionEntry,
  type MovementFacts, type PaymentFacts
} from '../domain/posting-rules'
import { postEntry, reverseEntry, type PostedEntry } from './ledger'

/**
 * Entry points used by the operational modules. Each one runs inside the
 * operation's own transaction: the operation and its accounting are atomic.
 */

/** True when the draft moves money; a zero operation (e.g. a free sale) has nothing to post. */
const movesMoney = (draft: EntryDraft): boolean =>
  draft.lines.some(line => line.debitMinor !== 0n || line.creditMinor !== 0n)

/**
 * A sale collected for $0 (free products, 100% discount) produces only zero
 * lines: there is no accounting fact, so it is skipped instead of failing the
 * sale with ACCOUNTING_TOO_FEW_LINES.
 */
export async function recordSaleCollection (tx: TransactionPort, store: string, payment: PaymentFacts, settlement: SaleSettlement): Promise<PostedEntry | null> {
  const draft = saleCollectionEntry(payment, settlement)
  return movesMoney(draft) ? postEntry(tx, store, draft) : null
}

export async function recordRefundPayment (tx: TransactionPort, store: string, payment: PaymentFacts): Promise<PostedEntry | null> {
  const draft = refundEntry(payment)
  return movesMoney(draft) ? postEntry(tx, store, draft) : null
}

export async function recordCashMovement (tx: TransactionPort, store: string,
  movement: MovementFacts & { originalMovementId?: string | null }): Promise<PostedEntry | null> {
  if (movement.type === 'REVERSAL') {
    if (!movement.originalMovementId) return null
    return reverseEntry(tx, store, {
      originalSourceType: 'CASH_MOVEMENT',
      originalSourceId: movement.originalMovementId,
      sourceId: movement.id,
      accountingDate: businessDate(movement.createdAt),
      description: 'Reversión de movimiento de caja',
      createdBy: movement.actorId
    })
  }
  const draft = cashMovementEntry(movement)
  return draft ? postEntry(tx, store, draft) : null
}

export async function recordCashOpening (tx: TransactionPort, store: string, session: {
  id: string, registerId: string, openingSource: string, openingMinor: string,
  openingVarianceMinor: string | null, openedBy: string, openedAt: string
}): Promise<PostedEntry | null> {
  const draft = openingEntry({
    sessionId: session.id,
    registerId: session.registerId,
    source: session.openingSource as 'PREVIOUS_SESSION' | 'TREASURY' | 'OTHER_DOCUMENTED',
    openingMinor: session.openingMinor,
    openingVarianceMinor: session.openingVarianceMinor,
    actorId: session.openedBy,
    openedAt: session.openedAt
  })
  return draft ? postEntry(tx, store, draft) : null
}

export async function recordCashClosing (tx: TransactionPort, store: string, session: {
  id: string, registerId: string, varianceMinor: string | null, closedBy: string | null, closedAt: string | null
}): Promise<PostedEntry | null> {
  const draft = closingVarianceEntry({
    sessionId: session.id,
    registerId: session.registerId,
    varianceMinor: session.varianceMinor ?? '0',
    actorId: session.closedBy ?? 'system',
    closedAt: session.closedAt ?? new Date().toISOString()
  })
  return draft ? postEntry(tx, store, draft) : null
}
