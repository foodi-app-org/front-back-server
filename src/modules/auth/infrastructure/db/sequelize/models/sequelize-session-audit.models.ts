import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const TEMPORARY_SESSION_TABLE = 'temporary_sessions'
export const SECURITY_EVENT_TABLE = 'security_events'

/**
 * Short-lived store session (e.g. employee QR access). Independent from the
 * global session: no refresh token, bound to one store, revocable.
 */
export class SequelizeTemporarySessionModel extends Model {
  declare id: string

  declare userId: string

  declare employeeId: string | null

  declare idStore: string

  declare purpose: string

  declare method: string

  declare sourceId: string | null

  declare expiresAt: Date

  declare revokedAt: Date | null

  declare revokedReason: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const temporarySessionColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  employeeId: { type: DataTypes.STRING(36), allowNull: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  purpose: { type: DataTypes.STRING(40), allowNull: false },
  method: { type: DataTypes.STRING(40), allowNull: false },
  /** Credential that created it (e.g. employee access code id). */
  sourceId: { type: DataTypes.STRING(36), allowNull: true },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  revokedAt: { type: DataTypes.DATE, allowNull: true },
  revokedReason: { type: DataTypes.STRING(40), allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeTemporarySessionModel.init(temporarySessionColumns, {
  sequelize,
  modelName: 'TemporarySession',
  tableName: TEMPORARY_SESSION_TABLE,
  freezeTableName: true,
  timestamps: true
})

/** Append-only security audit trail (never stores tokens or secrets). */
export class SequelizeSecurityEventModel extends Model {
  declare id: string

  declare type: string

  declare userId: string | null

  declare actorId: string | null

  declare idStore: string | null

  declare ip: string | null

  declare metadata: Record<string, unknown> | null

  declare createdAt: Date
}

export const securityEventColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  type: { type: DataTypes.STRING(60), allowNull: false },
  userId: { type: DataTypes.STRING(36), allowNull: true },
  actorId: { type: DataTypes.STRING(36), allowNull: true },
  idStore: { type: DataTypes.STRING(36), allowNull: true },
  ip: { type: DataTypes.STRING(64), allowNull: true },
  metadata: { type: DataTypes.JSON, allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeSecurityEventModel.init(securityEventColumns, {
  sequelize,
  modelName: 'SecurityEvent',
  tableName: SECURITY_EVENT_TABLE,
  freezeTableName: true,
  timestamps: true,
  updatedAt: false
})
