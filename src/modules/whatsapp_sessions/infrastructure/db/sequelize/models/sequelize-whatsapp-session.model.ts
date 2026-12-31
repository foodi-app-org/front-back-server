import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const WHATSAPP_SESSION_TABLE = 'whatsapp_sessions'

export enum WhatsappSessionScope {
  /** Personal number of a user inside this store. */
  USER = 'USER',
  /** Corporate number of the store. */
  STORE = 'STORE'
}

export class SequelizeWhatsappSessionModel extends Model {
  declare id: string

  declare idStore: string

  declare scope: WhatsappSessionScope

  declare ownerUserId: string | null

  declare remoteSessionId: string

  declare phone: string | null

  declare status: string

  declare createdBy: string

  declare lastStatusAt: Date | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const whatsappSessionColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  scope: { type: DataTypes.STRING(8), allowNull: false },
  ownerUserId: { type: DataTypes.STRING(36), allowNull: true },
  remoteSessionId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  phone: { type: DataTypes.STRING(20), allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'disconnected' },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  lastStatusAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeWhatsappSessionModel.init(whatsappSessionColumns, {
  sequelize,
  modelName: 'WhatsappSession',
  tableName: WHATSAPP_SESSION_TABLE,
  freezeTableName: true,
  timestamps: true
})
