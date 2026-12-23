import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/** Pago a proveedor (F9): banco o efectivo de caja; lo no aplicado queda como anticipo (1330) del tercero. */
export class SequelizeSupplierPaymentModel extends Model {}

/**
 * Rastro de la liquidación (nulo en pagos anteriores a 2026-12-22). `settlementId` une las partes de un pago mixto;
 * `debtMinor` es el saldo de las facturas abonadas antes del pago (el mismo valor en cada parte: no se suma).
 */
export const settlementColumns = {
  settlementId: { type: DataTypes.STRING(36), allowNull: true },
  resolution: { type: DataTypes.STRING(10), allowNull: true },
  debtMinor: { type: DataTypes.BIGINT, allowNull: true },
  advanceReason: { type: DataTypes.STRING(300), allowNull: true }
}

export const supplierPaymentColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  method: { type: DataTypes.STRING(8), allowNull: false },
  sessionId: { type: DataTypes.STRING(36), allowNull: true },
  cashMovementId: { type: DataTypes.STRING(36), allowNull: true },
  amountMinor: { type: DataTypes.BIGINT, allowNull: false },
  appliedMinor: { type: DataTypes.BIGINT, allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  reference: { type: DataTypes.STRING(200), allowNull: true },
  status: { type: DataTypes.STRING(10), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  voidedBy: { type: DataTypes.STRING(100), allowNull: true },
  voidedAt: { type: DataTypes.DATE, allowNull: true },
  voidReason: { type: DataTypes.STRING(300), allowNull: true },
  ...settlementColumns
}

SequelizeSupplierPaymentModel.init(supplierPaymentColumns, {
  sequelize, modelName: 'supplier_payments', tableName: 'supplier_payments', freezeTableName: true, timestamps: true, updatedAt: false
})

/** Aplicación de un pago o anticipo a una factura; `entrySourceId` = asiento que la contabilizó. */
export class SequelizePaymentApplicationModel extends Model {}

export const paymentApplicationColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  paymentId: { type: DataTypes.STRING(36), allowNull: false },
  invoiceId: { type: DataTypes.STRING(36), allowNull: false },
  amountMinor: { type: DataTypes.BIGINT, allowNull: false },
  entrySourceType: { type: DataTypes.STRING(30), allowNull: false },
  entrySourceId: { type: DataTypes.STRING(120), allowNull: false },
  status: { type: DataTypes.STRING(10), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizePaymentApplicationModel.init(paymentApplicationColumns, {
  sequelize, modelName: 'supplier_payment_applications', tableName: 'supplier_payment_applications', freezeTableName: true, timestamps: true, updatedAt: false
})
