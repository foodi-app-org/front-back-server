import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { InventoryLotError } from '../../domain/inventory-lots'
import type { InventoryUnitRef } from '../../domain/inventory-reservation'
import { InventoryLots, lotsReady } from '../../infrastructure/lots/inventory-lots'
import { InventoryLedger } from '../../infrastructure/reservations/inventory-ledger'

export interface HoldInventoryLotInput { lotId: string, blockedQty: number, expectedBlocked?: number | null, reason?: string | null }
export interface HoldInventoryLotResult extends InventoryUnitRef { lotId: string, blockedQty: number, previous: number }

const REASON_MAX = 300

/** Otra persona apartó o liberó unidades del lote desde que se leyó. */
export class InventoryLotChangedError extends InventoryLotError {
  constructor (readonly blockedQty: number) {
    super('INVENTORY_LOT_CHANGED', `Otra persona cambió lo apartado de este lote: ahora hay ${blockedQty}. Revisa la cantidad y confirma de nuevo.`)
  }
}

/**
 * Aparta de la venta unidades de un lote (dañadas, vencidas, en revisión) o las libera. No mueve existencias ni costo:
 * dar de baja lo dañado es un ajuste. `blockedQty` es el total que debe quedar: repetir la petición no cambia nada.
 */
export class HoldInventoryLotUseCase {
  constructor (private readonly storeId: string) {}

  async execute (input: HoldInventoryLotInput, actor: { id: string, canApprove: boolean }): Promise<HoldInventoryLotResult> {
    const reason = String(input.reason ?? '').trim()
    const blockedQty = Number(input.blockedQty)

    if (reason.length > REASON_MAX) throw new InventoryLotError('INVENTORY_LOT_REASON_TOO_LONG', `El motivo admite máximo ${REASON_MAX} caracteres`)

    return await new SequelizeCashRepository(this.storeId).transaction(async (port, transaction) => {
      if (!await lotsReady(this.storeId, transaction)) throw new InventoryLotError('INVENTORY_LOTS_UNAVAILABLE', 'Este comercio todavía no lleva las existencias por origen')
      const lots = new InventoryLots(this.storeId, transaction)
      const unit = await lots.unitOf(input.lotId)
      const ledger = new InventoryLedger(port, this.storeId)

      await ledger.lock([unit])
      const { previous } = await lots.hold(input.lotId, blockedQty, reason, actor.id)

      // Con la unidad bloqueada; al lanzar se revierte lo que `hold` escribió. Repetir el mismo total no choca.
      if (input.expectedBlocked != null && Number(input.expectedBlocked) !== previous && blockedQty !== previous) throw new InventoryLotChangedError(previous)
      // Apartar y liberar quedan trazados con su motivo; repetir el mismo valor no cambia nada y no lo pide.
      if (blockedQty !== previous && reason === '') {
        throw new InventoryLotError('INVENTORY_LOT_REASON_REQUIRED', blockedQty > previous ? 'Indica por qué apartas estas unidades' : 'Indica por qué vuelven a la venta estas unidades')
      }
      if (blockedQty > previous && !actor.canApprove) {
        const key = `${unit.unitType}:${unit.unitId}`
        const free = ((await ledger.stock([unit])).get(key)?.onHand ?? 0) - ((await ledger.reserved([unit])).get(key) ?? 0)

        if (free < 0) throw new InventoryLotError('INVENTORY_LOT_COMMITTED', 'Hay cuentas abiertas que necesitan estas unidades. Pide a un responsable que lo autorice.')
      }
      await ledger.enqueue([unit])

      return { ...unit, lotId: input.lotId, blockedQty, previous }
    })
  }
}
