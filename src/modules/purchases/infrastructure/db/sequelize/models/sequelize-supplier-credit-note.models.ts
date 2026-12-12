import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/** Nota crédito del proveedor sobre una factura (F10): devolución física o rebaja de precio. */
export class SequelizeSupplierCreditNoteModel extends Model {}

export const supplierCreditNoteColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  invoiceId: { type: DataTypes.STRING(36), allowNull: false },
  docNumber: { type: DataTypes.STRING(30), allowNull: false },
  docKey: { type: DataTypes.STRING(120), allowNull: false },
  issueDate: { type: DataTypes.STRING(10), allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  reason: { type: DataTypes.STRING(300), allowNull: false },
  baseMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  totalMinor: { type: DataTypes.BIGINT, allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeSupplierCreditNoteModel.init(supplierCreditNoteColumns, {
  sequelize, modelName: 'supplier_credit_notes', tableName: 'supplier_credit_notes', freezeTableName: true, timestamps: true, updatedAt: false
})

export class SequelizeSupplierCreditNoteLineModel extends Model {}

export const supplierCreditNoteLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  creditNoteId: { type: DataTypes.STRING(36), allowNull: false },
  invoiceLineId: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  baseMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  capitalMinor: { type: DataTypes.BIGINT, allowNull: false },
  inStockMinor: { type: DataTypes.BIGINT, allowNull: false },
  soldMinor: { type: DataTypes.BIGINT, allowNull: false }
}

SequelizeSupplierCreditNoteLineModel.init(supplierCreditNoteLineColumns, {
  sequelize, modelName: 'supplier_credit_note_lines', tableName: 'supplier_credit_note_lines', freezeTableName: true, timestamps: false
})

/** Devolución al proveedor de mercancía aún no facturada (sale al costo de la recepción, §45.6). */
export class SequelizePurchaseReturnModel extends Model {}

export const purchaseReturnColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  receiptLineId: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  costMinor: { type: DataTypes.BIGINT, allowNull: false },
  reason: { type: DataTypes.STRING(300), allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizePurchaseReturnModel.init(purchaseReturnColumns, {
  sequelize, modelName: 'purchase_returns', tableName: 'purchase_returns', freezeTableName: true, timestamps: true, updatedAt: false
})
