import { randomUUID } from 'node:crypto'

import {
  type ConnectionState, connectionState, type MediaAccount, type MediaConnection, type MediaPage,
  type MediaProvider, MediaSourceError, shouldRefreshToken
} from '../domain/media-source'
import type {
  AuthorizationRequest, ImageInspector, InspectedImage, IssuedToken, MediaAuthorizer, MediaConnectionRepository,
  MediaGateway, TokenVault
} from '../domain/ports'
import { TtlCache } from './ttl-cache'

export const PAGE_TTL_MS = 5 * 60_000
const ACCOUNT_TTL_MS = 10 * 60_000

/** Downloads in memory at once in the whole process (each up to 10 MB). */
export const MAX_PARALLEL_DOWNLOADS = 3
const MAX_IMAGE_SIDE = 12_000
/** A small compressed file can expand to gigabytes of pixels when the device decodes it. */
const MAX_IMAGE_PIXELS = 40_000_000
const CURSOR = /^[\w=+/-]{1,1024}$/
const EXTERNAL_ID = /^\d{1,40}$/

export interface ConnectionView {
  provider: MediaProvider
  state: ConnectionState
  username: string | null
  displayName: string | null
  connectedAt: Date | null
}

export interface MediaPageView extends MediaPage {
  account: MediaAccount
}

export interface ImportedImage extends InspectedImage {
  bytes: Buffer
}

/** Process-wide state shared by the per-request services (keys always include store and connection). */
export class MediaSourceRuntime {
  readonly pages = new TtlCache<MediaPage>(PAGE_TTL_MS, 200)

  readonly accounts = new TtlCache<MediaAccount>(ACCOUNT_TTL_MS, 50)

  readonly refreshes = new Map<string, Promise<string>>()

  downloads = 0
}

export interface MediaSourcesDependencies {
  storeId: string
  provider: MediaProvider
  repository: MediaConnectionRepository
  gateway: MediaGateway
  authorizer: MediaAuthorizer
  vault: TokenVault
  inspect: ImageInspector
  runtime: MediaSourceRuntime
  now?: () => Date
}

/** Connection, browsing and import of one provider for one store. Knows nothing about products. */
export class MediaSourcesService {
  constructor (private readonly deps: MediaSourcesDependencies) {}

  private get now (): Date { return this.deps.now?.() ?? new Date() }

  /** Binds the encrypted token to its store: a row copied to another store cannot be opened. */
  private get vaultContext (): string { return `${this.deps.storeId}:${this.deps.provider}` }

  private view (connection: MediaConnection | null): ConnectionView {
    return {
      provider: this.deps.provider,
      state: connectionState(connection, this.now),
      username: connection?.username ?? null,
      displayName: connection?.displayName ?? null,
      connectedAt: connection?.connectedAt ?? null
    }
  }

  /** Local read only: never calls the provider. */
  async connection (): Promise<ConnectionView> {
    return this.view(await this.deps.repository.find(this.deps.provider))
  }

  async startAuthorization (userId: string, request: AuthorizationRequest) {
    return await this.deps.authorizer.start({ userId, storeId: this.deps.storeId }, request)
  }

  async completeAuthorization (userId: string, transactionId: string, assertion: string): Promise<ConnectionView> {
    const token = this.deps.authorizer.complete({ userId, storeId: this.deps.storeId }, transactionId, assertion)
    const account = await this.deps.gateway.account(token.accessToken)
    const connection: MediaConnection = {
      connectionId: randomUUID(),
      provider: this.deps.provider,
      externalId: account.externalId,
      username: account.username,
      displayName: account.name,
      ...this.sealed(token),
      revoked: false,
      connectedBy: userId,
      connectedAt: this.now
    }

    await this.deps.repository.save(connection)
    this.deps.runtime.accounts.set(this.cacheKey(connection), account)

    return this.view(connection)
  }

  /** Deletes the token and the account data. Photos already imported belong to the store's catalog. */
  async disconnect (): Promise<ConnectionView> {
    const connection = await this.deps.repository.find(this.deps.provider)

    await this.deps.repository.remove(this.deps.provider)
    if (connection) this.forget(connection)

    return this.view(null)
  }

  async page (cursor: string | null, refresh = false): Promise<MediaPageView> {
    if (cursor !== null && !CURSOR.test(cursor)) throw new MediaSourceError('INVALID_INPUT')
    const { connection, token } = await this.session()

    if (refresh && cursor === null) this.deps.runtime.pages.deleteByPrefix(this.cacheKey(connection))

    return await this.guarded(connection, async () => {
      const [account, page] = await Promise.all([
        this.deps.runtime.accounts.get(this.cacheKey(connection), async () => await this.deps.gateway.account(token)),
        this.deps.runtime.pages.get(`${this.cacheKey(connection)}:${cursor ?? ''}`,
          async () => await this.deps.gateway.page(token, connection.externalId, cursor))
      ])

      if (account.username !== connection.username) {
        await this.deps.repository.update(connection.connectionId, { username: account.username, displayName: account.name })
      }

      return { ...page, account }
    })
  }

  /** Downloads one photo and checks what it really is. Nothing is written to disk. */
  async image (assetId: string, signal?: AbortSignal): Promise<ImportedImage> {
    if (!EXTERNAL_ID.test(assetId)) throw new MediaSourceError('INVALID_INPUT')
    const { runtime, gateway, inspect } = this.deps

    if (runtime.downloads >= MAX_PARALLEL_DOWNLOADS) throw new MediaSourceError('BUSY')
    runtime.downloads += 1
    try {
      const { connection, token } = await this.session()

      return await this.guarded(connection, async () => {
        // The listed address expires: the current one is always asked for.
        const asset = await gateway.asset(token, assetId)

        if (asset.kind !== 'PHOTO') throw new MediaSourceError('NOT_A_PHOTO')
        if (!asset.previewUrl) throw new MediaSourceError('NOT_FOUND')
        const bytes = await gateway.download(asset.previewUrl, signal)
        const image = inspect(bytes)

        if (!image || image.width < 1 || image.height < 1) throw new MediaSourceError('INVALID_IMAGE')
        if (Math.max(image.width, image.height) > MAX_IMAGE_SIDE || image.width * image.height > MAX_IMAGE_PIXELS) {
          throw new MediaSourceError('IMAGE_TOO_LARGE')
        }

        return { ...image, bytes }
      })
    } finally {
      runtime.downloads -= 1
    }
  }

  private cacheKey (connection: MediaConnection): string {
    return `${this.deps.storeId}:${connection.connectionId}`
  }

  private forget (connection: MediaConnection): void {
    this.deps.runtime.pages.deleteByPrefix(this.cacheKey(connection))
    this.deps.runtime.accounts.deleteByPrefix(this.cacheKey(connection))
  }

  private sealed (token: IssuedToken): Pick<MediaConnection, 'tokenCipher' | 'tokenExpiresAt' | 'tokenRefreshedAt'> {
    return {
      tokenCipher: this.deps.vault.seal(token.accessToken, this.vaultContext),
      tokenExpiresAt: token.expiresAt,
      tokenRefreshedAt: this.now
    }
  }

  private async session (): Promise<{ connection: MediaConnection, token: string }> {
    const connection = await this.deps.repository.find(this.deps.provider)
    const state = connectionState(connection, this.now)

    if (!connection || state === 'DISCONNECTED') throw new MediaSourceError('NOT_CONNECTED')
    if (state !== 'CONNECTED') throw new MediaSourceError(state)
    const token = this.deps.vault.open(connection.tokenCipher, this.vaultContext)

    if (token === null) throw new MediaSourceError('EXPIRED')

    return { connection, token: shouldRefreshToken(connection, this.now) ? await this.refreshed(connection, token) : token }
  }

  /** One refresh per connection at a time; if it fails the current token is still valid. */
  private async refreshed (connection: MediaConnection, token: string): Promise<string> {
    const key = this.cacheKey(connection)
    const running = this.deps.runtime.refreshes.get(key)

    if (running) return await running
    const task = (async () => {
      try {
        const next = await this.deps.gateway.refresh(token)

        // Conditional write: a disconnection during the refresh is never undone.
        await this.deps.repository.update(connection.connectionId, this.sealed(next))

        return next.accessToken
      } catch {
        return token
      }
    })().finally(() => { this.deps.runtime.refreshes.delete(key) })

    this.deps.runtime.refreshes.set(key, task)

    return await task
  }

  private async guarded <T>(connection: MediaConnection, task: () => Promise<T>): Promise<T> {
    try {
      return await task()
    } catch (error) {
      if (error instanceof MediaSourceError && error.code === 'REVOKED') {
        await this.deps.repository.update(connection.connectionId, { revoked: true })
        this.forget(connection)
      }
      throw error
    }
  }
}
