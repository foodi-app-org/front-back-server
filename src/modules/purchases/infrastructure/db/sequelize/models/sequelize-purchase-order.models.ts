import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DataTypes, Model } from 'sequelize'

const sequelize = connect()

/** Montos en unidades menores (centavos) BIGINT; Sequelize los entrega como string en Postgres. */
type Minor = string | number

/** Referencia de compra de una unidad de inventario a un proveedor. `lastCostMinor` nunca es costo contable. */
export class SequelizeSupplierProductModel extends Model {
  declare id: string

  declare idStore: string

  declare thirdPartyId: string

  declare unitType: string

  declare unitId: string

  declare supplierSku: string | null

  declare purchaseUnit: string | null

  declare conversionFactor: number

  declare lastCostMinor: Minor | null

  declare preferred: boolean

  declare createdAt: Date

  declare updatedAt: Date
}

export const supplierProductColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  supplierSku: { type: DataTypes.STRING(60), allowNull: true },
  purchaseUnit: { type: DataTypes.STRING(60), allowNull: true },
  conversionFactor: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  lastCostMinor: { type: DataTypes.BIGINT, allowNull: true },
  preferred: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeSupplierProductModel.init(supplierProductColumns, {
  sequelize,
  modelName: 'supplier_products',
  tableName: 'supplier_products',
  freezeTableName: true,
  timestamps: true
})

export class SequelizePurchaseOrderModel extends Model {
  declare id: string

  declare idStore: string

  declare number: number

  declare thirdPartyId: string

  declare status: string

  declare issueDate: string

  declare expectedDate: string | null

  declare notes: string | null

  declare currency: string

  declare subtotalMinor: Minor

  declare taxMinor: Minor

  declare totalMinor: Minor

  declare idempotencyKey: string

  declare requestHash: string

  declare createdBy: string

  declare approvedBy: string | null

  declare approvedAt: Date | null

  declare closedBy: string | null

  declare closedAt: Date | null

  declare closeReason: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const purchaseOrderColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  status: { type: DataTypes.STRING(20), allowNull: false },
  issueDate: { type: DataTypes.STRING(10), allowNull: false },
  expectedDate: { type: DataTypes.STRING(10), allowNull: true },
  notes: { type: DataTypes.STRING(500), allowNull: true },
  currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'COP' },
  subtotalMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  totalMinor: { type: DataTypes.BIGINT, allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  approvedBy: { type: DataTypes.STRING(100), allowNull: true },
  approvedAt: { type: DataTypes.DATE, allowNull: true },
  closedBy: { type: DataTypes.STRING(100), allowNull: true },
  closedAt: { type: DataTypes.DATE, allowNull: true },
  closeReason: { type: DataTypes.STRING(300), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizePurchaseOrderModel.init(purchaseOrderColumns, {
  sequelize,
  modelName: 'purchase_orders',
  tableName: 'purchase_orders',
  freezeTableName: true,
  timestamps: true
})

export class SequelizePurchaseOrderLineModel extends Model {
  declare id: string

  declare idStore: string

  declare orderId: string

  declare lineNo: number

  declare unitType: string

  declare unitId: string

  declare description: string | null

  declare qtyOrdered: number

  declare qtyReceived: number

  declare qtyInvoiced: number

  declare unitPriceMinor: Minor

  declare taxCode: string | null

  declare baseMinor: Minor

  declare taxMinor: Minor
}

export const purchaseOrderLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  orderId: { type: DataTypes.STRING(36), allowNull: false },
  lineNo: { type: DataTypes.INTEGER, allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  description: { type: DataTypes.STRING(200), allowNull: true },
  qtyOrdered: { type: DataTypes.INTEGER, allowNull: false },
  qtyReceived: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  qtyInvoiced: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  unitPriceMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxCode: { type: DataTypes.STRING(20), allowNull: true },
  baseMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false }
}

SequelizePurchaseOrderLineModel.init(purchaseOrderLineColumns, {
  sequelize,
  modelName: 'purchase_order_lines',
  tableName: 'purchase_order_lines',
  freezeTableName: true,
  timestamps: false
})

/** Consecutivo por comercio y tipo de documento de compra (OC, recepción…), tomado con bloqueo de fila. */
export class SequelizePurchaseCounterModel extends Model {
  declare idStore: string

  declare kind: string

  declare nextNumber: number
}

export const purchaseCounterColumns = {
  idStore: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  kind: { type: DataTypes.STRING(30), primaryKey: true, allowNull: false },
  nextNumber: { type: DataTypes.INTEGER, allowNull: false }
}

SequelizePurchaseCounterModel.init(purchaseCounterColumns, {
  sequelize,
  modelName: 'purchase_counters',
  tableName: 'purchase_counters',
  freezeTableName: true,
  timestamps: false
})
