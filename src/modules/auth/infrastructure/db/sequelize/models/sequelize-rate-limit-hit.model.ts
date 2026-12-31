import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/**
 * One row per attempt counted by the rate limiter (login, password reset,
 * account linking/switching, QR access, invitation acceptance...).
 *
 * Stored in the database instead of process memory so limits survive
 * restarts and are shared by every server instance. `key` is a SHA-256 of
 * "<bucket>:<email|ip|...>": e-mails and IPs are never stored in clear.
 * Rows older than a day are purged automatically.
 */
export const RATE_LIMIT_HIT_TABLE = 'rate_limit_hits'

export class SequelizeRateLimitHitModel extends Model {
  declare id: number

  declare key: string

  declare at: Date
}

export const rateLimitHitColumns = {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  key: { type: DataTypes.STRING(64), allowNull: false },
  at: { type: DataTypes.DATE, allowNull: false }
}

SequelizeRateLimitHitModel.init(rateLimitHitColumns, {
  sequelize,
  modelName: 'RateLimitHit',
  tableName: RATE_LIMIT_HIT_TABLE,
  freezeTableName: true,
  timestamps: false,
  indexes: [{ fields: ['key', 'at'] }, { fields: ['at'] }]
})
