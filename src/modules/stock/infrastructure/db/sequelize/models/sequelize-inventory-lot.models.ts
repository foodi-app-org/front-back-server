import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const INVENTORY_LOTS = 'inventory_lots'
export const INVENTORY_LOT_MOVES = 'inventory_lot_moves'
export const INVENTORY_LOT_ALLOCATIONS = 'inventory_lot_allocations'

/** Lote de procedencia: de dónde salieron las unidades, cuántas quedan y cuánto costaron al entrar. */
export class SequelizeInventoryLotModel extends Model {}

export const inventoryLotColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  origin: { type: DataTypes.STRING(12), allowNull: false },
  qtyInitial: { type: DataTypes.INTEGER, allowNull: false },
  qtyOnHand: { type: DataTypes.INTEGER, allowNull: false },
  /** Apartadas de la venta (daño, vencimiento, revisión). Su compromiso vive en `inventory_reservations` (LOT_HOLD). */
  blockedQty: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  blockReason: { type: DataTypes.STRING(300), allowNull: true },
  /** Costo por unidad con el que entró; null = desconocido. No es el costo contable de las ventas (promedio móvil). */
  unitCostMinor: { type: DataTypes.BIGINT, allowNull: true },
  lotCode: { type: DataTypes.STRING(60), allowNull: true },
  expiresAt: { type: DataTypes.STRING(10), allowNull: true },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: true },
  sourceDocType: { type: DataTypes.STRING(40), allowNull: true },
  sourceDocId: { type: DataTypes.STRING(100), allowNull: true },
  /** Línea de la recepción: une el lote con su factura y con las devoluciones al proveedor. */
  receiptLineId: { type: DataTypes.STRING(36), allowNull: true },
  /** Orden de salida (primero el más antiguo). */
  receivedAtMs: { type: DataTypes.BIGINT, allowNull: false }
}

SequelizeInventoryLotModel.init(inventoryLotColumns, {
  sequelize, modelName: INVENTORY_LOTS, tableName: INVENTORY_LOTS, freezeTableName: true, timestamps: false
})

/** Asignación de un movimiento del kardex a un lote. Solo se agrega: es la traza de qué lote salió o volvió. */
export class SequelizeInventoryLotMoveModel extends Model {}

export const inventoryLotMoveColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  lotId: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  /** ENTRY | EXIT | RETURN | RECONCILE | HOLD */
  kind: { type: DataTypes.STRING(12), allowNull: false },
  /** Unidades con signo; 0 en HOLD. */
  qty: { type: DataTypes.INTEGER, allowNull: false },
  /** Cambio de unidades apartadas de la venta. */
  blockedDelta: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  /** Fila de `stock_history` que lo causó; null cuando no hay movimiento de existencias. */
  movementId: { type: DataTypes.STRING(36), allowNull: true },
  /** Venta de la que salió o a la que se reintegra. */
  saleRef: { type: DataTypes.STRING(100), allowNull: true },
  note: { type: DataTypes.STRING(300), allowNull: true },
  actorId: { type: DataTypes.STRING(100), allowNull: true },
  atMs: { type: DataTypes.BIGINT, allowNull: false }
}

SequelizeInventoryLotMoveModel.init(inventoryLotMoveColumns, {
  sequelize, modelName: INVENTORY_LOT_MOVES, tableName: INVENTORY_LOT_MOVES, freezeTableName: true, timestamps: false
})

/**
 * De qué lote son las unidades de una reserva (cuenta abierta o pedido en espera). Solo cuentan las de reservas ACTIVE:
 * liberar, cobrar o mover la cuenta no exige tocar estas filas.
 */
export class SequelizeInventoryLotAllocationModel extends Model {}

export const inventoryLotAllocationColumns = {
  reservationId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  lotId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  /** Alguien eligió este origen: no se cambia por otro para atender una venta distinta. */
  pinned: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
}

SequelizeInventoryLotAllocationModel.init(inventoryLotAllocationColumns, {
  sequelize, modelName: INVENTORY_LOT_ALLOCATIONS, tableName: INVENTORY_LOT_ALLOCATIONS, freezeTableName: true, timestamps: false
})
