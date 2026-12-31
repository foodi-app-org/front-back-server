import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const EMPLOYEE_ACCESS_CODE_TABLE = 'employee_access_codes'

export enum AccessCodeStatus {
  GENERATED = 'GENERATED',
  REDEEMED = 'REDEEMED',
  REVOKED = 'REVOKED',
  EXPIRED = 'EXPIRED'
}

/**
 * Temporary access QR for an employee (public schema: redeemed before the
 * store is known). Only the SHA-256 of the token is stored.
 */
export class SequelizeEmployeeAccessCodeModel extends Model {
  declare id: string

  declare idStore: string

  declare eId: string

  declare userId: string

  declare tokenHash: string

  declare status: AccessCodeStatus

  declare expiresAt: Date

  declare createdBy: string

  /** Device that started the email challenge (hash of a claim secret). */
  declare claimHash: string | null

  declare challengeHash: string | null

  /** Where the current challenge code was sent (EMAIL | WHATSAPP). */
  declare challengeChannel: string | null

  declare challengeExpiresAt: Date | null

  declare challengeAttempts: number

  declare redeemedAt: Date | null

  declare revokedAt: Date | null

  declare sessionId: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const employeeAccessCodeColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  eId: { type: DataTypes.STRING(36), allowNull: false },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: AccessCodeStatus.GENERATED },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  claimHash: { type: DataTypes.STRING(64), allowNull: true },
  challengeHash: { type: DataTypes.STRING(64), allowNull: true },
  challengeChannel: { type: DataTypes.STRING(16), allowNull: true },
  challengeExpiresAt: { type: DataTypes.DATE, allowNull: true },
  challengeAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  redeemedAt: { type: DataTypes.DATE, allowNull: true },
  revokedAt: { type: DataTypes.DATE, allowNull: true },
  sessionId: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeEmployeeAccessCodeModel.init(employeeAccessCodeColumns, {
  sequelize,
  modelName: 'EmployeeAccessCode',
  tableName: EMPLOYEE_ACCESS_CODE_TABLE,
  freezeTableName: true,
  timestamps: true
})
