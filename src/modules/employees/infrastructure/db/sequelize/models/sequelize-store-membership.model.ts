import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/**
 * Public index of user → store memberships.
 *
 * It only speeds up "which stores can this user open" (login, store switcher).
 * Authorization always re-validates against the tenant `employees` table.
 */
export const STORE_MEMBERSHIP_TABLE = 'store_memberships'

export class SequelizeStoreMembershipModel extends Model {
  declare id: string

  declare userId: string

  declare idStore: string

  declare eId: string

  declare status: string

  declare createdAt: Date

  declare updatedAt: Date
}

export const storeMembershipColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  userId: { type: DataTypes.STRING(36), allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  eId: { type: DataTypes.UUID, allowNull: false },
  status: { type: DataTypes.STRING(20), allowNull: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeStoreMembershipModel.init(storeMembershipColumns, {
  sequelize,
  modelName: 'StoreMembership',
  tableName: STORE_MEMBERSHIP_TABLE,
  freezeTableName: true,
  timestamps: true,
  indexes: [{ unique: true, fields: ['userId', 'idStore'] }]
})
