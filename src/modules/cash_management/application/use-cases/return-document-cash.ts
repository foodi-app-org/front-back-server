import type { CashMovement } from '../../domain/entities/cash.entity'
import type { TransactionPort } from '../../domain/repositories/cash.repository'
import { requireRule } from '../../domain/services/cash-money'
import {
 type Actor,find, lockSession, postMovement
} from './cash-operations'

/**
 * Movimiento inverso de uno de caja: el de un documento anulado (pago a proveedor, gasto) o uno escrito a mano que se
 * corrige. Si la caja original no se ha cerrado, el inverso va a esa misma caja y solo lo hace quien la abrió. Si ya se
 * cerró, su arqueo no se toca: el dinero entra o sale en la caja abierta que indica quien corrige. Devuelve null si la
 * caja ya había revertido el movimiento: el efectivo no se mueve dos veces.
 */
export async function returnDocumentCash (tx: TransactionPort, actor: Actor, input: {
  movementId: string, amountMinor: string, originalSessionId: string, returnSessionId?: string | null, reason: string, reference: string | null, idempotencyKey: string
  /** Sentido del inverso; por defecto entra dinero (el documento lo había sacado). */
  direction?: 'IN' | 'OUT'
}, hash: string): Promise<CashMovement | null> {
  const original = await lockSession(tx, actor.storeId, input.originalSessionId)

  if (await find<CashMovement>(tx, 'cash_movements', actor.storeId, 'originalMovementId', input.movementId)) return null
  let session = original

  if (original.status === 'CLOSED') {
    requireRule(input.returnSessionId, 'CASH_RETURN_SESSION_REQUIRED', 'La caja de donde salió el efectivo ya se cerró. Abre tu caja e indica que el dinero entra en ella')
    session = await lockSession(tx, actor.storeId, String(input.returnSessionId))
  } else {
    requireRule(!input.returnSessionId || input.returnSessionId === original.id, 'CASH_RETURN_SESSION_OPEN', 'La caja de donde salió el efectivo no se ha cerrado: el dinero vuelve a esa misma caja')
  }
  requireRule(session.openedBy === actor.id, 'SESSION_OPERATOR_MISMATCH', 'Solo quien abrió la caja puede reingresar el efectivo')

  return await postMovement(tx, session, actor, {
    type: 'REVERSAL', direction: input.direction ?? 'IN', amountMinor: input.amountMinor, reason: input.reason.slice(0, 1000), reference: input.reference?.slice(0, 200) ?? null,
    originalMovementId: input.movementId, idempotencyKey: input.idempotencyKey.slice(0, 100)
  }, hash)
}
