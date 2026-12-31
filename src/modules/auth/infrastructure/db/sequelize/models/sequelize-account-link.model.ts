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

  /** Last fresh proof (login, link or step-up) of each account. */
  declare proofAtA: Date | null

  declare proofAtB: Date | null

  /** When the link was created or last renewed (re-linking). It expires after ACCOUNT_LINK_MAX_AGE_DAYS. */
  declare linkedAt: Date | null

  /** Last "someone entered your account through a link" e-mail sent to each account. */
  declare noticeAtA: Date | null

  declare noticeAtB: Date | null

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
  proofAtA: { type: DataTypes.DATE, allowNull: true },
  proofAtB: { type: DataTypes.DATE, allowNull: true },
  linkedAt: { type: DataTypes.DATE, allowNull: true },
  noticeAtA: { type: DataTypes.DATE, allowNull: true },
  noticeAtB: { type: DataTypes.DATE, allowNull: true },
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
