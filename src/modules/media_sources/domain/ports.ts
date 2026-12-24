import type {
 MediaAccount, MediaAsset, MediaConnection, MediaPage, MediaProvider
} from './media-source'

export interface IssuedToken {
  accessToken: string
  expiresAt: Date
}

/** Read-only access to one external gallery. Implementations translate every failure to MediaSourceError. */
export interface MediaGateway {
  account(token: string): Promise<MediaAccount>
  page(token: string, accountId: string, cursor: string | null): Promise<MediaPage>
  /** Current address and kind of one file. The provider only answers for files of the token's account. */
  asset(token: string, assetId: string): Promise<MediaAsset>
  refresh(token: string): Promise<IssuedToken>
  download(url: string, signal?: AbortSignal): Promise<Buffer>
}

export interface AuthorizationRequest {
  returnOrigin: string
  callbackUrl?: string
  callbackSecret?: string
}

/** User and store that started the authorization: only they can complete it. */
export interface AuthorizationOwner {
  userId: string
  storeId: string
}

export interface MediaAuthorizer {
  start(owner: AuthorizationOwner, request: AuthorizationRequest): Promise<{ transactionId: string, authorizationUrl: string, expiresAt: string }>
  /** Single use: a second call with the same transaction fails. */
  complete(owner: AuthorizationOwner, transactionId: string, assertion: string): IssuedToken
}

/** Connections of ONE store. */
export interface MediaConnectionRepository {
  find(provider: MediaProvider): Promise<MediaConnection | null>
  /** Replaces the previous connection of the provider. */
  save(connection: MediaConnection): Promise<void>
  /** Conditional on `connectionId`: false when it was disconnected or replaced meanwhile. */
  update(connectionId: string, changes: Partial<Pick<MediaConnection, 'tokenCipher' | 'tokenExpiresAt' | 'tokenRefreshedAt' | 'revoked' | 'username' | 'displayName'>>): Promise<boolean>
  remove(provider: MediaProvider): Promise<void>
}

export interface TokenVault {
  seal(token: string, context: string): string
  /** Null when the installation key changed or the value belongs to another store. */
  open(sealed: string, context: string): string | null
}

export interface InspectedImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  width: number
  height: number
}

/** Reads the real format and size from the bytes, without decoding pixels. Null when not supported. */
export type ImageInspector = (bytes: Buffer) => InspectedImage | null
