import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const INVENTORY_ENTRIES = 'inventory_entries'

/** Entrada de inventario sin compra (sobrante, inicial o preparación): documento idempotente e inmutable. */
export class SequelizeInventoryEntryModel extends Model {}

export const inventoryEntryColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  origin: { type: DataTypes.STRING(12), allowNull: false },
  units: { type: DataTypes.INTEGER, allowNull: false },
  stockAfter: { type: DataTypes.INTEGER, allowNull: false },
  /** Costo por unidad y valor contabilizado; null = entraron sin costo. */
  unitCostMinor: { type: DataTypes.BIGINT, allowNull: true },
  valueMinor: { type: DataTypes.BIGINT, allowNull: true },
  note: { type: DataTypes.STRING(300), allowNull: true },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeInventoryEntryModel.init(inventoryEntryColumns, {
  sequelize, modelName: INVENTORY_ENTRIES, tableName: INVENTORY_ENTRIES, freezeTableName: true, timestamps: true, updatedAt: false
})
