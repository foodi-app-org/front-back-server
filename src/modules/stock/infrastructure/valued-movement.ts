import { randomUUID } from 'node:crypto'

import type { Transaction } from 'sequelize'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { StockSourceDocument } from '../domain/types'
import SequelizeStockHistory from './db/sequelize/models/sequelize-stock-history.model'
import { InventoryLots, type LotHint } from './lots/inventory-lots'
import { InventoryLedger } from './reservations/inventory-ledger'
import {
 sequelizeStockHistoryProbe, stockHistorySourceRow, tableHasColumns
} from './stock-history-source'

export interface InventoryUnit { unitType: 'PRODUCT' | 'EXTRA', unitId: string }

export class InventoryMovementError extends Error {
  constructor (readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) {
    super(message)
    this.name = 'InventoryMovementError'
  }
}

export interface ValuedMovementInput {
  unit: InventoryUnit
  /** Unidades (+ entrada, − salida). */
  delta: number
  type: 'RESTOCK' | 'ADJUST'
  meta: Record<string, unknown>
  source: StockSourceDocument
  /** Costo unitario informativo y variación de valor de la fila (columnas de costo del kardex). */
  unitCostMinor: bigint | null
  valueDeltaMinor: bigint | null
  /** Procedencia: proveedor, lote y vencimiento de una entrada; lote del que sale una devolución o un reverso. */
  lot?: LotHint
}

/**
 * Movimiento de inventario valorado de un documento de compra (recepción, reverso, devolución a proveedor): la
 * ÚNICA ruta de compras que toca unidades (roadmap §44.2). En la transacción del documento: lee la existencia
 * (el llamador ya bloqueó las unidades con `InventoryLedger.lock`, en orden determinista), valida que una salida
 * no consuma unidades comprometidas en cuentas abiertas, actualiza el stock por modelo, escribe la fila de kardex
 * con origen y costo, y encola la disponibilidad en el outbox (se publica tras el commit).
 */
export async function applyValuedMovement (port: TransactionPort, transaction: Transaction, storeId: string, input: ValuedMovementInput): Promise<{ before: number, after: number }> {
  const ledger = new InventoryLedger(port, storeId)
  const key = `${input.unit.unitType}:${input.unit.unitId}`
  const row = (await ledger.stock([input.unit])).get(key)

  if (!row) throw new InventoryMovementError('INVENTORY_UNIT_NOT_FOUND', 'El producto no existe')
  if (!row.managed) {
    throw new InventoryMovementError('INVENTORY_UNIT_NOT_MANAGED', `Activa el control de inventario de «${row.name}» para moverlo con costo`)
  }
  if (!Number.isInteger(input.delta) || input.delta === 0) throw new InventoryMovementError('INVENTORY_QTY_INVALID', 'Cantidad inválida')
  if (input.delta < 0) {
    const available = (await ledger.availability([input.unit])).get(key)
    // Lo apartado por daño se devuelve al proveedor desde su propio lote: no compite con su bloqueo.
    const own = await new InventoryLots(storeId, transaction).blockedOf(input.unit, input.lot)
    const free = Math.min(row.onHand, (available ? available.available : row.onHand) + own)

    if (-input.delta > free) {
      throw new InventoryMovementError('INVENTORY_UNAVAILABLE', `Solo hay ${free} unidades disponibles de «${row.name}»`, { requested: -input.delta, available: free })
    }
  }
  const schema = getTenantName(storeId)
  const after = row.onHand + input.delta

  if (input.unit.unitType === 'PRODUCT') {
    await SequelizeProductModel.schema(schema).update({ stock: after }, { where: { pId: input.unit.unitId }, transaction })
  } else {
    await SequelizeProductExtra.schema(schema).update({ stock: after }, { where: { exPid: input.unit.unitId }, transaction })
  }
  const probe = sequelizeStockHistoryProbe(connect(), schema, transaction)
  const withCost = await tableHasColumns(probe, 'stock_history', ['unitCostMinor', 'valueDeltaMinor'])
  const movementId = randomUUID()

  await SequelizeStockHistory.schema(schema).create({
    id: movementId,
    pId: input.unit.unitId,
    delta: input.delta,
    type: input.type,
    meta: JSON.stringify({ ...input.meta, unitType: input.unit.unitType, previous: row.onHand }),
    ...await stockHistorySourceRow(probe, input.source),
    ...(withCost ? {
      unitCostMinor: input.unitCostMinor === null ? null : String(input.unitCostMinor),
      valueDeltaMinor: input.valueDeltaMinor === null ? null : String(input.valueDeltaMinor)
    } : {}),
    createdAt: new Date(),
    updatedAt: new Date()
  }, { transaction })
  await new InventoryLots(storeId, transaction).apply({
    unit: input.unit, delta: input.delta, movementId, source: input.source, meta: input.meta, unitCostMinor: input.unitCostMinor, hint: input.lot
  })
  await ledger.enqueue([input.unit])

  return { before: row.onHand, after }
}

/**
 * Ajuste de valor sin unidades (factura posterior a la recepción, nota crédito): fila de kardex con delta 0 y la
 * variación de valor, para que el kardex valorado cuadre con 1435. No cambia existencias ni disponibilidad.
 */
export async function recordValueAdjustment (transaction: Transaction, storeId: string, input: { unit: InventoryUnit, valueDeltaMinor: bigint, meta: Record<string, unknown>, source: StockSourceDocument }): Promise<void> {
  if (input.valueDeltaMinor === 0n) return
  const schema = getTenantName(storeId)
  const probe = sequelizeStockHistoryProbe(connect(), schema, transaction)

  if (!await tableHasColumns(probe, 'stock_history', ['unitCostMinor', 'valueDeltaMinor'])) return
  await SequelizeStockHistory.schema(schema).create({
    pId: input.unit.unitId,
    delta: 0,
    type: 'ADJUST',
    meta: JSON.stringify({ ...input.meta, unitType: input.unit.unitType }),
    ...await stockHistorySourceRow(probe, input.source),
    unitCostMinor: null,
    valueDeltaMinor: String(input.valueDeltaMinor),
    createdAt: new Date(),
    updatedAt: new Date()
  }, { transaction })
}
