import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/**
 * Accounts proven to belong to the same person (e.g. a personal account that
 * owns a store and another one used as an employee).
 *
 * One row per pair, stored with `userA < userB`. The auth versions of both
 * accounts at link time are kept: a password change or "log out everywhere"
 * on either account bumps its version and silently invalidates the link, so
 * a stolen session can never keep pivoting into the other account.
 */
export const ACCOUNT_LINK_TABLE = 'account_links'

export class SequelizeAccountLinkModel extends Model {
  declare id: string
  declare userA: string
  declare userB: string
  declare authVersionA: number
  declare authVersionB: number
  declare createdBy: string
  declare createdAt: Date
  declare updatedAt: Date
}

export const accountLinkColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  userA: { type: DataTypes.STRING(36), allowNull: false },
  userB: { type: DataTypes.STRING(36), allowNull: false },
  authVersionA: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  authVersionB: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeAccountLinkModel.init(accountLinkColumns, {
  sequelize,
  modelName: 'AccountLink',
  tableName: ACCOUNT_LINK_TABLE,
  freezeTableName: true,
  timestamps: true,
  indexes: [
    { unique: true, fields: ['userA', 'userB'] },
    { fields: ['userB'] }
  ]
})
