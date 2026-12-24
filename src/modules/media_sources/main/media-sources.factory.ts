import { getTenantName } from '../../../shared/utils/tenant.utils'
import { MediaSourceRuntime, MediaSourcesService } from '../application/media-sources.service'
import type { MediaProvider } from '../domain/media-source'
import type { MediaAuthorizer, MediaGateway } from '../domain/ports'
import { SequelizeMediaConnectionRepository } from '../infrastructure/db/sequelize/sequelize-media-connection.repository'
import { inspectImage } from '../infrastructure/images/inspect-image'
import { InstagramGateway } from '../infrastructure/instagram/instagram.gateway'
import { InstagramBrokerAuthorizer } from '../infrastructure/instagram/instagram-broker.authorizer'
import { InstallationTokenVault } from '../infrastructure/security/token-vault'

const runtime = new MediaSourceRuntime()
const vault = new InstallationTokenVault()
/** A new provider is one more entry here (gateway + authorizer); nothing else changes. */
const PROVIDERS: Readonly<Record<MediaProvider, { gateway: MediaGateway, authorizer: MediaAuthorizer }>> = {
  INSTAGRAM: { gateway: new InstagramGateway(), authorizer: new InstagramBrokerAuthorizer() }
}

/** `storeId` must come from a verified membership, never from the client. */
export const MediaSourcesServiceFactory = (storeId: string, provider: MediaProvider): MediaSourcesService =>
  new MediaSourcesService({
    storeId, provider, ...PROVIDERS[provider], vault, runtime, inspect: inspectImage,
    repository: new SequelizeMediaConnectionRepository(getTenantName(storeId), storeId)
  })
