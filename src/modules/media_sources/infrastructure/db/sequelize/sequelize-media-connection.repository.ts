import { models } from '../../../../../shared/infrastructure/db/sequelize/orm/models'
import type { MediaConnection, MediaProvider } from '../../../domain/media-source'
import type { MediaConnectionRepository } from '../../../domain/ports'

const ATTRIBUTES = [
  'provider', 'connectionId', 'externalId', 'username', 'displayName', 'tokenCipher', 'tokenExpiresAt',
  'tokenRefreshedAt', 'revoked', 'connectedBy', 'connectedAt'
]

export class SequelizeMediaConnectionRepository implements MediaConnectionRepository {
  constructor (private readonly tenant: string, private readonly idStore: string) {}

  private get model () { return models.MediaSourceConnection.schema(this.tenant) }

  async find (provider: MediaProvider): Promise<MediaConnection | null> {
    const row = await this.model.findOne({ where: { provider, idStore: this.idStore }, attributes: ATTRIBUTES })

    if (!row) return null
    const value = row.get()

    return {
      connectionId: value.connectionId,
      provider,
      externalId: value.externalId,
      username: value.username,
      displayName: value.displayName ?? null,
      tokenCipher: value.tokenCipher,
      tokenExpiresAt: new Date(value.tokenExpiresAt),
      tokenRefreshedAt: new Date(value.tokenRefreshedAt),
      revoked: Boolean(value.revoked),
      connectedBy: value.connectedBy,
      connectedAt: new Date(value.connectedAt)
    }
  }

  async save (connection: MediaConnection): Promise<void> {
    await this.model.upsert({ ...connection, idStore: this.idStore })
  }

  async update (connectionId: string, changes: Parameters<MediaConnectionRepository['update']>[1]): Promise<boolean> {
    const [affected] = await this.model.update(changes, { where: { connectionId, idStore: this.idStore } })

    return affected > 0
  }

  async remove (provider: MediaProvider): Promise<void> {
    await this.model.destroy({ where: { provider, idStore: this.idStore } })
  }
}
