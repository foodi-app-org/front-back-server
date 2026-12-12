import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/** Documento de gasto (plan de proveedores, fase 1). Esquema por tenant: usar siempre `.schema(tenant)`. */
export class SequelizeExpenseModel extends Model {}

export const expenseColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: true },
  docKind: { type: DataTypes.STRING(24), allowNull: false },
  docPrefix: { type: DataTypes.STRING(10), allowNull: false, defaultValue: '' },
  docNumber: { type: DataTypes.STRING(30), allowNull: true },
  docKey: { type: DataTypes.STRING(120), allowNull: true },
  issueDate: { type: DataTypes.STRING(10), allowNull: false },
  dueDate: { type: DataTypes.STRING(10), allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  paymentMode: { type: DataTypes.STRING(8), allowNull: false },
  sessionId: { type: DataTypes.STRING(36), allowNull: true },
  cashMovementId: { type: DataTypes.STRING(36), allowNull: true },
  status: { type: DataTypes.STRING(10), allowNull: false },
  subtotalMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  nonRecoverableMinor: { type: DataTypes.BIGINT, allowNull: false },
  totalMinor: { type: DataTypes.BIGINT, allowNull: false },
  paidMinor: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
  reference: { type: DataTypes.STRING(200), allowNull: true },
  notes: { type: DataTypes.STRING(500), allowNull: true },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  voidedBy: { type: DataTypes.STRING(100), allowNull: true },
  voidedAt: { type: DataTypes.DATE, allowNull: true },
  voidReason: { type: DataTypes.STRING(300), allowNull: true }
}
SequelizeExpenseModel.init(expenseColumns, { sequelize, modelName: 'expenses', tableName: 'expenses', freezeTableName: true, timestamps: true, updatedAt: false })

export class SequelizeExpenseLineModel extends Model {}
export const expenseLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  expenseId: { type: DataTypes.STRING(36), allowNull: false },
  lineNo: { type: DataTypes.INTEGER, allowNull: false },
  categoryKey: { type: DataTypes.STRING(20), allowNull: false },
  description: { type: DataTypes.STRING(200), allowNull: false },
  baseMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  nonRecoverableMinor: { type: DataTypes.BIGINT, allowNull: false }
}
SequelizeExpenseLineModel.init(expenseLineColumns, { sequelize, modelName: 'expense_lines', tableName: 'expense_lines', freezeTableName: true, timestamps: false })

export class SequelizeExpensePaymentModel extends Model {}
export const expensePaymentColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  expenseId: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  method: { type: DataTypes.STRING(8), allowNull: false },
  sessionId: { type: DataTypes.STRING(36), allowNull: true },
  cashMovementId: { type: DataTypes.STRING(36), allowNull: true },
  amountMinor: { type: DataTypes.BIGINT, allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  reference: { type: DataTypes.STRING(200), allowNull: true },
  status: { type: DataTypes.STRING(10), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}
SequelizeExpensePaymentModel.init(expensePaymentColumns, { sequelize, modelName: 'expense_payments', tableName: 'expense_payments', freezeTableName: true, timestamps: false })
