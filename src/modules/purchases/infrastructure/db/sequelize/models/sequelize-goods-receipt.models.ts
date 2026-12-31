import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DataTypes, Model } from 'sequelize'

const sequelize = connect()

type Minor = string | number

/** Recepción de mercancía: el único documento de compras que mueve unidades (roadmap §44.3). */
export class SequelizeGoodsReceiptModel extends Model {
  declare id: string

  declare idStore: string

  declare number: number

  declare thirdPartyId: string

  declare purchaseOrderId: string | null

  declare status: string

  declare receivedAt: Date

  declare accountingDate: string

  declare notes: string | null

  declare costMinor: Minor

  declare idempotencyKey: string

  declare requestHash: string

  declare createdBy: string

  declare reversedBy: string | null

  declare reversedAt: Date | null

  declare reverseReason: string | null

  declare createdAt: Date
}

export const goodsReceiptColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  purchaseOrderId: { type: DataTypes.STRING(36), allowNull: true },
  status: { type: DataTypes.STRING(12), allowNull: false },
  receivedAt: { type: DataTypes.DATE, allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  notes: { type: DataTypes.STRING(500), allowNull: true },
  costMinor: { type: DataTypes.BIGINT, allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  reversedBy: { type: DataTypes.STRING(100), allowNull: true },
  reversedAt: { type: DataTypes.DATE, allowNull: true },
  reverseReason: { type: DataTypes.STRING(300), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeGoodsReceiptModel.init(goodsReceiptColumns, {
  sequelize, modelName: 'goods_receipts', tableName: 'goods_receipts', freezeTableName: true, timestamps: true, updatedAt: false
})

export class SequelizeGoodsReceiptLineModel extends Model {
  declare id: string

  declare idStore: string

  declare receiptId: string

  declare lineNo: number

  declare purchaseOrderLineId: string | null

  declare unitType: string

  declare unitId: string

  declare qty: number

  declare unitCostMinor: Minor

  declare costMinor: Minor

  declare qtyInvoiced: number

  declare qtyReturned: number

  /** Versión de la capa de valoración tras esta entrada: el reverso exige que nada la haya movido después. */
  declare layerVersion: number

  declare lotCode: string | null

  declare expiresAt: string | null
}

export const goodsReceiptLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  receiptId: { type: DataTypes.STRING(36), allowNull: false },
  lineNo: { type: DataTypes.INTEGER, allowNull: false },
  purchaseOrderLineId: { type: DataTypes.STRING(36), allowNull: true },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  unitCostMinor: { type: DataTypes.BIGINT, allowNull: false },
  costMinor: { type: DataTypes.BIGINT, allowNull: false },
  qtyInvoiced: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  qtyReturned: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  layerVersion: { type: DataTypes.INTEGER, allowNull: false },
  lotCode: { type: DataTypes.STRING(60), allowNull: true },
  expiresAt: { type: DataTypes.STRING(10), allowNull: true }
}

SequelizeGoodsReceiptLineModel.init(goodsReceiptLineColumns, {
  sequelize, modelName: 'goods_receipt_lines', tableName: 'goods_receipt_lines', freezeTableName: true, timestamps: false
})

/** Apertura valorada (D-P13): documento idempotente que da valor a existencias sin costo. */
export class SequelizeInventoryOpeningModel extends Model {
  declare id: string

  declare idStore: string

  declare idempotencyKey: string

  declare requestHash: string

  declare valueMinor: Minor

  declare units: number

  declare createdBy: string

  declare createdAt: Date
}

export const inventoryOpeningColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false, unique: true },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  valueMinor: { type: DataTypes.BIGINT, allowNull: false },
  units: { type: DataTypes.INTEGER, allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeInventoryOpeningModel.init(inventoryOpeningColumns, {
  sequelize, modelName: 'inventory_openings', tableName: 'inventory_openings', freezeTableName: true, timestamps: true, updatedAt: false
})
