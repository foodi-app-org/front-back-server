import { randomUUID } from 'node:crypto'

import {
 MediaSourceRuntime, type MediaSourcesDependencies, MediaSourcesService
} from '../../application/media-sources.service'
import { type MediaConnection, MediaSourceError } from '../../domain/media-source'
import type { MediaConnectionRepository, MediaGateway } from '../../domain/ports'
import { inspectImage } from '../../infrastructure/images/inspect-image'
import { InstallationTokenVault } from '../../infrastructure/security/token-vault'

export const DAY = 24 * 60 * 60_000

/** Minimal JPEG structure (SOI, SOF0 with the size, EOI). */
export const jpegBytes = (width: number, height: number): Buffer => {
  const frame = Buffer.from([0xFF, 0xC0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])

  frame.writeUInt16BE(height, 5)
  frame.writeUInt16BE(width, 7)

  return Buffer.concat([Buffer.from([0xFF, 0xD8]), frame, Buffer.from([0xFF, 0xD9])])
}

/** Same contract as the Sequelize repository: `update` is conditional on the connection id. */
export class MemoryConnections implements MediaConnectionRepository {
  row: MediaConnection | null = null

  async find () { return this.row && { ...this.row } }

  async save (connection: MediaConnection) { this.row = { ...connection } }

  async update (connectionId: string, changes: Partial<MediaConnection>) {
    if (this.row?.connectionId !== connectionId) return false
    this.row = { ...this.row, ...changes }

    return true
  }

  async remove () { this.row = null }
}

export const fakeGateway = (overrides: Partial<Record<keyof MediaGateway, jest.Mock>> = {}) => ({
  account: jest.fn(async () => ({ externalId: '1789', username: 'mi.tienda', name: 'Mi tienda', pictureUrl: null })),
  page: jest.fn(async () => ({ items: [], nextCursor: null })),
  asset: jest.fn(async (_token: string, id: string) => ({ id, kind: 'PHOTO', previewUrl: 'https://scontent.cdninstagram.com/a.jpg' })),
  refresh: jest.fn(async () => ({ accessToken: 'token-2', expiresAt: new Date(Date.now() + 60 * DAY) })),
  download: jest.fn(async () => jpegBytes(1080, 1350)),
  ...overrides
})

export const vault = new InstallationTokenVault({ JWT_SECRET: 'secreto-de-prueba-largo' })

export const connected = (storeId = 'store-a', overrides: Partial<MediaConnection> = {}): MediaConnection => ({
  connectionId: randomUUID(), provider: 'INSTAGRAM', externalId: '1789', username: 'mi.tienda', displayName: 'Mi tienda',
  tokenCipher: vault.seal('token-1', `${storeId}:INSTAGRAM`),
  tokenExpiresAt: new Date(Date.now() + 50 * DAY), tokenRefreshedAt: new Date(), revoked: false,
  connectedBy: 'user-1', connectedAt: new Date(), ...overrides
})

export const buildService = (overrides: Partial<MediaSourcesDependencies> = {}) => {
  const repository = new MemoryConnections()
  const gateway = fakeGateway()
  const authorizer = {
    start: jest.fn(),
    complete: jest.fn(() => ({ accessToken: 'token-1', expiresAt: new Date(Date.now() + 60 * DAY) }))
  }
  const deps = {
    storeId: 'store-a', provider: 'INSTAGRAM' as const, repository, gateway: gateway as never, authorizer, vault,
    inspect: inspectImage, runtime: new MediaSourceRuntime(), ...overrides
  }

  return { service: new MediaSourcesService(deps), repository: deps.repository as MemoryConnections, gateway, authorizer, runtime: deps.runtime }
}

export const codeOf = async (task: Promise<unknown>): Promise<string> => {
  try { await task } catch (error) { return error instanceof MediaSourceError ? error.code : `UNEXPECTED ${String(error)}` }

  return 'OK'
}
