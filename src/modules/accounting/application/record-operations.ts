import type { SaleSettlement } from 'exact-cart-totals'
import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { businessDate } from '../domain/journal'
import {
  cashMovementEntry, closingVarianceEntry, openingEntry, refundEntry, saleCollectionEntry,
  type MovementFacts, type PaymentFacts
} from '../domain/posting-rules'
import { postEntry, reverseEntry, type PostedEntry } from './ledger'

/**
 * Entry points used by the operational modules. Each one runs inside the
 * operation's own transaction: the operation and its accounting are atomic.
 */

export function recordSaleCollection (tx: TransactionPort, store: string, payment: PaymentFacts, settlement: SaleSettlement): Promise<PostedEntry> {
  return postEntry(tx, store, saleCollectionEntry(payment, settlement))
}

export function recordRefundPayment (tx: TransactionPort, store: string, payment: PaymentFacts): Promise<PostedEntry> {
  return postEntry(tx, store, refundEntry(payment))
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
