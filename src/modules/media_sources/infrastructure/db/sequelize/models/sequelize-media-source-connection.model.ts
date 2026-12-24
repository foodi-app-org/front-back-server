import {
 BOOLEAN, DATE, Model, STRING, TEXT
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import type { MediaConnection } from '../../../../domain/media-source'

const sequelize = connect()

export const MEDIA_SOURCE_CONNECTION_MODEL = 'media_source_connections'

export interface IMediaSourceConnection extends Omit<MediaConnection, 'provider'> {
  provider: string
  idStore: string
}

export class SequelizeMediaSourceConnectionModel extends Model<IMediaSourceConnection> implements IMediaSourceConnection {
  declare connectionId: string

  declare provider: string

  declare idStore: string

  declare externalId: string

  declare username: string

  declare displayName: string | null

  declare tokenCipher: string

  declare tokenExpiresAt: Date

  declare tokenRefreshedAt: Date

  declare revoked: boolean

  declare connectedBy: string

  declare connectedAt: Date
}

export const mediaSourceConnectionColumns = {
  // One connection per provider and store.
  provider: { type: STRING(24), primaryKey: true, allowNull: false },
  connectionId: { type: STRING(36), allowNull: false },
  idStore: { type: STRING(36), allowNull: false },
  externalId: { type: STRING(40), allowNull: false },
  username: { type: STRING(80), allowNull: false },
  displayName: { type: STRING(160), allowNull: true },
  tokenCipher: { type: TEXT, allowNull: false },
  tokenExpiresAt: { type: DATE, allowNull: false },
  tokenRefreshedAt: { type: DATE, allowNull: false },
  revoked: { type: BOOLEAN, allowNull: false, defaultValue: false },
  connectedBy: { type: STRING(36), allowNull: false },
  connectedAt: { type: DATE, allowNull: false }
}

SequelizeMediaSourceConnectionModel.init(mediaSourceConnectionColumns, {
  sequelize,
  modelName: MEDIA_SOURCE_CONNECTION_MODEL,
  freezeTableName: true,
  timestamps: false
})

export default SequelizeMediaSourceConnectionModel
