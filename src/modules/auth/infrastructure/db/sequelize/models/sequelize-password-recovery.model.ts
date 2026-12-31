import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const PASSWORD_RECOVERY_CHALLENGE_TABLE = 'password_recovery_challenges'

/**
 * WhatsApp recovery codes (no e-mail provider). Only hashes are stored: the
 * challenge id held by the client and the 6-digit code.
 */
export class SequelizePasswordRecoveryChallengeModel extends Model {
  declare id: string

  declare challengeHash: string

  declare userId: string

  declare idStore: string

  declare phone: string

  declare codeHash: string

  declare attempts: number

  declare expiresAt: Date

  declare consumedAt: Date | null

  declare requestIp: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const passwordRecoveryChallengeColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  challengeHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  phone: { type: DataTypes.STRING(20), allowNull: false },
  codeHash: { type: DataTypes.STRING(64), allowNull: false },
  attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  consumedAt: { type: DataTypes.DATE, allowNull: true },
  requestIp: { type: DataTypes.STRING(64), allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizePasswordRecoveryChallengeModel.init(passwordRecoveryChallengeColumns, {
  sequelize,
  modelName: 'PasswordRecoveryChallenge',
  tableName: PASSWORD_RECOVERY_CHALLENGE_TABLE,
  freezeTableName: true,
  timestamps: true
})
