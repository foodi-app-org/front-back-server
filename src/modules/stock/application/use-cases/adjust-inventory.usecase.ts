import { randomUUID } from 'node:crypto'

import { insert } from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashRepository } from '@modules/cash_management/domain/repositories/cash.repository'
import { bogotaDate } from '@modules/third_parties/domain/third-party'

import { availability, type InventoryUnitRef } from '../../domain/inventory-reservation'
import { InventoryLedger } from '../../infrastructure/reservations/inventory-ledger'

export class InventoryAdjustmentError extends Error {
  constructor (readonly code: string, message: string, readonly details: Record<string, unknown> | null = null) {
    super(message)
    this.name = 'InventoryAdjustmentError'
  }
}

export interface AdjustInventoryInput extends InventoryUnitRef {
  targetStock: number
  reason: string
  /** Lote del que sale la merma; ausente = orden de entrada. */
  lotId?: string | null
  /** Existencia que vio quien ajusta. Si ya no es esa, `targetStock` sacaría otra cantidad: se rechaza. */
  expectedStock?: number | null
}

export interface AdjustInventoryResult extends InventoryUnitRef {
  previous: number
  stock: number
  reserved: number
  available: number
  shortage: number
}

/**
 * Lowers the physical stock of a unit (physical count, waste). Raising stock goes
 * through entries (restock). Rules:
 * - a reason is always required and the movement is audited (ADJUST in the kardex
 *   with who, previous, target, committed units and approval);
 * - going below the units committed to open table tabs requires `canApprove`
 *   (inventory.approve). The tabs can still be charged; the shortage is visible and
 *   no new sale of the unit is possible until stock is available again;
 * - one transaction with the unit locked; availability is published via the outbox.
 */
export class AdjustInventoryUseCase {
  constructor (private readonly storeId: string, private readonly repository: CashRepository) {}

  async execute (input: AdjustInventoryInput, actor: { id: string; canApprove: boolean }): Promise<AdjustInventoryResult> {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''

    if (reason === '' || reason.length > 500) throw new InventoryAdjustmentError('INVENTORY_REASON_REQUIRED', 'Indica el motivo del ajuste (conteo físico, merma, daño…)')
    const target = Number(input.targetStock)

    if (!Number.isSafeInteger(target) || target < 0) throw new InventoryAdjustmentError('INVENTORY_INVALID_TARGET', 'La cantidad debe ser un entero mayor o igual a 0')
    const unit: InventoryUnitRef = { unitType: input.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(input.unitId) }

    return this.repository.transaction(async tx => {
      const ledger = new InventoryLedger(tx, this.storeId)

      await ledger.lock([unit])
      const key = `${unit.unitType}:${unit.unitId}`
      const row = (await ledger.stock([unit])).get(key)

      if (!row) throw new InventoryAdjustmentError('INVENTORY_UNIT_NOT_FOUND', 'El producto no existe')
      if (!row.managed) throw new InventoryAdjustmentError('INVENTORY_UNMANAGED', 'Este producto no controla inventario')
      if (input.expectedStock != null && Number(input.expectedStock) !== row.onHand) {
        throw new InventoryAdjustmentError('INVENTORY_STOCK_CHANGED', `La existencia cambió: ahora hay ${row.onHand}. Revisa la cantidad y confirma de nuevo.`, { onHand: row.onHand, expected: Number(input.expectedStock) })
      }
      if (target >= row.onHand) {
        throw new InventoryAdjustmentError('INVENTORY_ONLY_DECREASE', 'Para subir existencias registra una entrada de inventario')
      }
      const lotId = input.lotId?.trim() || null
      // Carga diferida: solo con transacción Sequelize real (las pruebas unitarias usan puertos simulados sin ella).
      const lots = tx.transaction
        ? new (require('../../infrastructure/lots/inventory-lots') as typeof import('../../infrastructure/lots/inventory-lots')).InventoryLots(this.storeId, tx.transaction as never)
        : null
      // Dar de baja lo que ya estaba apartado en su lote no compite con ese mismo bloqueo.
      const own = lotId ? Math.min(row.onHand - target, await lots?.blockedOf(unit, { lotId }) ?? 0) : 0
      const reserved = ((await ledger.reserved([unit])).get(key) ?? 0) - own
      const blocked = ((await ledger.blocked([unit])).get(key) ?? 0) - own
      // Solo una cuenta puede quedar sin sus unidades; lo apartado por daño o vencimiento no lo espera nadie.
      const accounts = Math.max(0, reserved - blocked)
      const short = accounts > 0 && target < reserved

      if (short && !actor.canApprove) {
        const aside = blocked > 0 ? ` y ${blocked} ${blocked === 1 ? 'apartada' : 'apartadas'} por daño o vencimiento` : ''

        throw new InventoryAdjustmentError('INVENTORY_BELOW_COMMITTED',
          `Quedarían ${target} unidades y hay ${accounts} comprometidas en mesas o pedidos en espera${aside}. Se necesita autorización para este ajuste.`,
          { onHand: row.onHand, reserved, blocked, target })
      }

      const [table, pk] = unit.unitType === 'PRODUCT' ? ['product_models', 'pId'] : ['products_extras', 'exPid']

      await tx.exec(`UPDATE ${tx.table(table)} SET "stock"=:target,"previousStock"=:previous WHERE "${pk}"=:id`,
        { target, previous: row.onHand, id: unit.unitId })
      const at = new Date().toISOString()
      const adjustmentId = randomUUID()
      // F7: la merma sale al costo promedio (Dr 519530 / Cr 1435) en la misma transacción. Carga diferida: solo con
      // transacción Sequelize real (las pruebas unitarias usan puertos simulados sin ella).
      const costMinor = tx.transaction
        ? await new (require('@modules/inventory_valuation/application/sale-costing') as typeof import('@modules/inventory_valuation/application/sale-costing')).SaleCosting(this.storeId, tx.transaction as never)
          .writeOff(tx, { unit, qty: row.onHand - target, stockAfter: target, adjustmentId, reason, actorId: actor.id, accountingDate: bogotaDate() })
        : null

      await insert(tx, 'stock_history', {
        id: adjustmentId, pId: unit.unitId, delta: target - row.onHand, type: 'ADJUST',
        meta: JSON.stringify({
          reason, previous: row.onHand, target, reserved, actorId: actor.id, lotId: lotId ?? undefined,
          approved: short, shortage: short ? reserved - target : 0, unitType: unit.unitType,
          costMinor: costMinor === null ? null : String(costMinor)
        }),
        createdAt: at, updatedAt: at
      })
      await lots?.apply({ unit, delta: target - row.onHand, movementId: adjustmentId, source: null, hint: { lotId } })
      await ledger.enqueue([unit])
      // Después de la salida: lo apartado que se dio de baja ya no cuenta.
      const state = availability(target, (await ledger.reserved([unit])).get(key) ?? 0, true)

      return { ...unit, previous: row.onHand, stock: target, reserved: state.reserved, available: state.available, shortage: state.shortage }
    })
  }
}
