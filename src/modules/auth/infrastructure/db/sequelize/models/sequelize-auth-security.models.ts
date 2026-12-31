import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/* =====================================================
 * Global identity security (public schema)
 *
 * Kept out of `users` (which has per-tenant copies): these rows describe
 * the global identity only.
 * ===================================================== */

export const USER_SECURITY_TABLE = 'user_security'
export const USER_IDENTITY_TABLE = 'user_identities'
export const PASSWORD_RESET_TABLE = 'password_reset_tokens'

/** Per-user credential state. Missing row ⇒ defaults (legacy users). */
export class SequelizeUserSecurityModel extends Model {
  declare userId: string

  /** Bumped to invalidate every access/refresh token of the user. */
  declare authVersion: number

  /** A password chosen by the user exists (legacy hashes do not count). */
  declare passwordSetAt: Date | null

  /** Email ownership proven (Google verified email or reset link). */
  declare emailVerifiedAt: Date | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const userSecurityColumns = {
  userId: { type: DataTypes.STRING(36), primaryKey: true },
  authVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  passwordSetAt: { type: DataTypes.DATE, allowNull: true },
  emailVerifiedAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeUserSecurityModel.init(userSecurityColumns, {
  sequelize,
  modelName: 'UserSecurity',
  tableName: USER_SECURITY_TABLE,
  freezeTableName: true,
  timestamps: true
})

/** External identity linked to a user (provider + stable subject). */
export class SequelizeUserIdentityModel extends Model {
  declare id: string

  declare userId: string

  declare provider: string

  declare subject: string

  declare email: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const userIdentityColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  provider: { type: DataTypes.STRING(32), allowNull: false },
  subject: { type: DataTypes.STRING(255), allowNull: false },
  email: { type: DataTypes.STRING, allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeUserIdentityModel.init(userIdentityColumns, {
  sequelize,
  modelName: 'UserIdentity',
  tableName: USER_IDENTITY_TABLE,
  freezeTableName: true,
  timestamps: true,
  indexes: [{ unique: true, fields: ['provider', 'subject'] }]
})

/** Single-use password reset tokens (hash only). */
export class SequelizePasswordResetModel extends Model {
  declare id: string

  declare userId: string

  declare tokenHash: string

  declare expiresAt: Date

  declare usedAt: Date | null

  declare requestIp: string | null

  /** False when the token was issued without proving the e-mail (WhatsApp OTP). */
  declare provesEmail: boolean

  declare createdAt: Date

  declare updatedAt: Date
}

export const passwordResetColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  usedAt: { type: DataTypes.DATE, allowNull: true },
  requestIp: { type: DataTypes.STRING(64), allowNull: true },
  provesEmail: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizePasswordResetModel.init(passwordResetColumns, {
  sequelize,
  modelName: 'PasswordResetToken',
  tableName: PASSWORD_RESET_TABLE,
  freezeTableName: true,
  timestamps: true
})
