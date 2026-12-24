import {
  type MediaAccount, type MediaAsset, type MediaItem, type MediaPage, MediaSourceError
} from '../../domain/media-source'
import type { IssuedToken, MediaGateway } from '../../domain/ports'
import {
 OutboundError, type OutboundOptions, outboundRequest, type OutboundResponse
} from '../http/outbound-request'
import {
 graphOrigin, INSTAGRAM_API_VERSION, isGraphUrl, isMediaUrl, mediaUrlOrNull, mockOrigin
} from './instagram-endpoints'

export const PAGE_SIZE = 24
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const JSON_MAX_BYTES = 2 * 1024 * 1024
const API_TIMEOUT_MS = 8_000
const DOWNLOAD_TIMEOUT_MS = 20_000
const RETRY_DELAY_MS = 400
const MEDIA_FIELDS = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,children{id,media_type,media_url,thumbnail_url}'

type Json = Record<string, unknown>
type Request = (url: string, options: OutboundOptions) => Promise<OutboundResponse>

const text = (value: unknown): string | null => typeof value === 'string' && value.trim() !== '' ? value : null
const toAsset = (raw: Json): MediaAsset => {
  const video = raw.media_type === 'VIDEO'

  return {
    id: String(raw.id ?? ''),
    kind: video ? 'VIDEO' : 'PHOTO',
    previewUrl: mediaUrlOrNull(video ? raw.thumbnail_url : raw.media_url)
  }
}

/** Unknown future types return null: they are left out instead of being taken for a photo. */
export const toMediaItem = (raw: Json): MediaItem | null => {
  const id = text(raw.id)

  if (!id) return null
  const base = {
    id,
    caption: text(raw.caption),
    takenAt: text(raw.timestamp),
    permalink: text(raw.permalink)?.startsWith('https://www.instagram.com/') ? String(raw.permalink) : null
  }

  if (raw.media_type === 'CAROUSEL_ALBUM') {
    const children = ((raw.children as { data?: Json[] } | undefined)?.data ?? [])
      .filter(child => child.media_type === 'IMAGE' || child.media_type === 'VIDEO')
      .map(toAsset)
    const cover = mediaUrlOrNull(raw.media_url) ?? children.find(child => child.previewUrl)?.previewUrl ?? null

    return { ...base, kind: 'CAROUSEL', previewUrl: cover, assets: children }
  }
  if (raw.media_type !== 'IMAGE' && raw.media_type !== 'VIDEO') return null
  const asset = toAsset(raw)

  return { ...base, kind: asset.kind, previewUrl: asset.previewUrl, assets: [asset] }
}

/** Codes of the Graph API error envelope. The message is never shown nor logged. */
export const toProviderError = (status: number, body: Json | null): MediaSourceError => {
  const error = (body?.error ?? {}) as { code?: unknown, is_transient?: unknown }
  const code = Number(error.code)

  if (code === 190 || code === 102) return new MediaSourceError('REVOKED')
  if (code === 4 || code === 17 || code === 32 || code === 613 || status === 429) return new MediaSourceError('RATE_LIMITED')
  if (code === 10 || (code >= 200 && code < 300)) return new MediaSourceError('PERMISSION_MISSING')
  if (status >= 500 || error.is_transient === true || code === 1 || code === 2) return new MediaSourceError('PROVIDER_UNAVAILABLE')
  if (status === 401) return new MediaSourceError('REVOKED')

  return new MediaSourceError(status === 404 || code === 100 ? 'NOT_FOUND' : 'PROVIDER_UNAVAILABLE')
}

/** Official "Instagram API with Instagram Login". Read-only: profile, media and token refresh. */
export class InstagramGateway implements MediaGateway {
  constructor (private readonly request: Request = outboundRequest, private readonly retryDelayMs = RETRY_DELAY_MS) {}

  async account (token: string): Promise<MediaAccount> {
    const raw = await this.api(`/${INSTAGRAM_API_VERSION}/me`, token, { fields: 'user_id,username,name,profile_picture_url' })
    const externalId = String(raw.user_id ?? '')
    const username = text(raw.username)

    if (!/^\d+$/.test(externalId) || !username) throw new MediaSourceError('PROVIDER_UNAVAILABLE')

    return { externalId, username, name: text(raw.name), pictureUrl: mediaUrlOrNull(raw.profile_picture_url) }
  }

  async page (token: string, accountId: string, cursor: string | null): Promise<MediaPage> {
    const raw = await this.api(`/${INSTAGRAM_API_VERSION}/${accountId}/media`, token, {
      fields: MEDIA_FIELDS, limit: String(PAGE_SIZE), ...(cursor ? { after: cursor } : {})
    })
    const paging = raw.paging as { next?: unknown, cursors?: { after?: unknown } } | undefined

    return {
      items: (Array.isArray(raw.data) ? raw.data as Json[] : []).map(toMediaItem).filter((item): item is MediaItem => item !== null),
      // `next` carries the token: only the cursor is used.
      nextCursor: paging?.next ? text(paging.cursors?.after) : null
    }
  }

  async asset (token: string, assetId: string): Promise<MediaAsset> {
    const raw = await this.api(`/${INSTAGRAM_API_VERSION}/${assetId}`, token, { fields: 'id,media_type,media_url,thumbnail_url' })

    // An album has no file of its own: its photos are imported one by one.
    if (raw.media_type !== 'IMAGE') throw new MediaSourceError('NOT_A_PHOTO')

    return toAsset(raw)
  }

  async refresh (token: string): Promise<IssuedToken> {
    const raw = await this.api('/refresh_access_token', token, { grant_type: 'ig_refresh_token' })
    const accessToken = text(raw.access_token)
    const expiresIn = Number(raw.expires_in)

    if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) throw new MediaSourceError('PROVIDER_UNAVAILABLE')

    return { accessToken, expiresAt: new Date(Date.now() + expiresIn * 1000) }
  }

  async download (url: string, signal?: AbortSignal): Promise<Buffer> {
    try {
      const { status, body } = await this.request(url, {
        allow: isMediaUrl, maxBytes: MAX_IMAGE_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS, signal, allowLoopback: mockOrigin() !== null
      })

      if (status !== 200) throw new MediaSourceError(status === 403 || status === 404 || status === 410 ? 'NOT_FOUND' : 'PROVIDER_UNAVAILABLE')

      return body
    } catch (error) {
      throw this.translate(error)
    }
  }

  private async api (path: string, token: string, params: Record<string, string>): Promise<Json> {
    const url = new URL(path, graphOrigin())

    for (const [name, value] of Object.entries({ ...params, access_token: token })) url.searchParams.set(name, value)
    try {
      return await this.once(url.toString())
    } catch (error) {
      // One retry, only for temporary failures (every call here is a read).
      if (!(error instanceof MediaSourceError) || (error.code !== 'PROVIDER_UNAVAILABLE' && error.code !== 'OFFLINE')) throw error
      await new Promise(resolve => setTimeout(resolve, this.retryDelayMs))

      return await this.once(url.toString())
    }
  }

  private async once (url: string): Promise<Json> {
    let response: OutboundResponse

    try {
      response = await this.request(url, {
        allow: isGraphUrl, maxBytes: JSON_MAX_BYTES, timeoutMs: API_TIMEOUT_MS, allowLoopback: mockOrigin() !== null
      })
    } catch (error) {
      throw this.translate(error)
    }
    let body: Json | null = null

    try { body = JSON.parse(response.body.toString('utf8')) as Json } catch { /* HTML error page */ }
    if (response.status !== 200 || !body || body.error) throw toProviderError(response.status, body)

    return body
  }

  private translate (error: unknown): Error {
    if (!(error instanceof OutboundError)) return error instanceof Error ? error : new MediaSourceError('PROVIDER_UNAVAILABLE')
    switch (error.reason) {
      case 'OFFLINE': return new MediaSourceError('OFFLINE')
      case 'TOO_LARGE': return new MediaSourceError('IMAGE_TOO_LARGE')
      case 'INTERRUPTED': case 'ABORTED': return new MediaSourceError('DOWNLOAD_INTERRUPTED')
      case 'BLOCKED': return new MediaSourceError('NOT_FOUND')
      default: return new MediaSourceError('PROVIDER_UNAVAILABLE')
    }
  }
}
