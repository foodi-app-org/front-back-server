/** External galleries a store can import its own photos from. */
export type MediaProvider = 'INSTAGRAM'

export const MEDIA_PROVIDERS: readonly MediaProvider[] = ['INSTAGRAM']

export const isMediaProvider = (value: unknown): value is MediaProvider =>
  typeof value === 'string' && (MEDIA_PROVIDERS as readonly string[]).includes(value)

export type MediaKind = 'PHOTO' | 'CAROUSEL' | 'VIDEO'

/** One file of a post. Videos are listed so the user understands the post, but cannot be imported. */
export interface MediaAsset {
  id: string
  kind: 'PHOTO' | 'VIDEO'
  /** Short-lived address of the provider: only for display, never stored. */
  previewUrl: string | null
}

export interface MediaItem {
  id: string
  kind: MediaKind
  caption: string | null
  takenAt: string | null
  permalink: string | null
  previewUrl: string | null
  assets: MediaAsset[]
}

export interface MediaAccount {
  externalId: string
  username: string
  name: string | null
  pictureUrl: string | null
}

export interface MediaPage {
  items: MediaItem[]
  nextCursor: string | null
}

export type ConnectionState = 'DISCONNECTED' | 'CONNECTED' | 'EXPIRED' | 'REVOKED'

export interface MediaConnection {
  /** New on every authorization: a late write of a previous connection never matches. */
  connectionId: string
  provider: MediaProvider
  externalId: string
  username: string
  displayName: string | null
  tokenCipher: string
  tokenExpiresAt: Date
  tokenRefreshedAt: Date
  revoked: boolean
  connectedBy: string
  connectedAt: Date
}

export const connectionState = (connection: MediaConnection | null, now: Date): ConnectionState => {
  if (!connection) return 'DISCONNECTED'
  if (connection.revoked) return 'REVOKED'

  return connection.tokenExpiresAt.getTime() <= now.getTime() ? 'EXPIRED' : 'CONNECTED'
}

const DAY_MS = 24 * 60 * 60_000

/** Meta only refreshes tokens that are at least 24 h old and still valid (60 days). */
export const shouldRefreshToken = (connection: MediaConnection, now: Date): boolean =>
  !connection.revoked &&
  now.getTime() - connection.tokenRefreshedAt.getTime() >= DAY_MS &&
  connection.tokenExpiresAt.getTime() > now.getTime() &&
  connection.tokenExpiresAt.getTime() - now.getTime() < 30 * DAY_MS

export type MediaSourceErrorCode =
  | 'INVALID_INPUT' | 'DISABLED' | 'AUTHORIZATION_FAILED'
  | 'NOT_CONNECTED' | 'EXPIRED' | 'REVOKED' | 'PERMISSION_MISSING'
  | 'RATE_LIMITED' | 'OFFLINE' | 'PROVIDER_UNAVAILABLE' | 'BUSY'
  | 'NOT_FOUND' | 'NOT_A_PHOTO' | 'INVALID_IMAGE' | 'IMAGE_TOO_LARGE' | 'DOWNLOAD_INTERRUPTED'

/** What happened and what the store can do about it. */
const MESSAGES: Readonly<Record<MediaSourceErrorCode, string>> = {
  INVALID_INPUT: 'La solicitud no es válida. Cierra la galería y vuelve a abrirla.',
  DISABLED: 'La conexión con Instagram todavía no está disponible en este equipo. Puedes agregar fotos desde tu dispositivo.',
  AUTHORIZATION_FAILED: 'La autorización venció o ya se usó. Inicia la conexión de nuevo.',
  NOT_CONNECTED: 'Conecta la cuenta de Instagram del comercio para ver sus fotos.',
  EXPIRED: 'La conexión con Instagram venció. Vuelve a conectar la cuenta.',
  REVOKED: 'Instagram retiró el acceso a la cuenta. Vuelve a conectarla.',
  PERMISSION_MISSING: 'Falta el permiso para ver las publicaciones. Vuelve a conectar la cuenta y acéptalo.',
  RATE_LIMITED: 'Instagram limitó las consultas por ahora. Espera unos minutos e inténtalo de nuevo.',
  OFFLINE: 'No hay conexión a internet. Revisa la red o agrega la foto desde tu dispositivo.',
  PROVIDER_UNAVAILABLE: 'Instagram no responde en este momento. Inténtalo de nuevo en unos minutos.',
  BUSY: 'Hay varias fotos descargándose. Espera un momento e inténtalo de nuevo.',
  NOT_FOUND: 'La publicación ya no está disponible en Instagram. Actualiza la galería.',
  NOT_A_PHOTO: 'Los videos no se pueden usar como imagen. Elige una fotografía.',
  INVALID_IMAGE: 'El archivo de Instagram no es una imagen compatible. Elige otra fotografía.',
  IMAGE_TOO_LARGE: 'La fotografía es demasiado grande. Elige otra o súbela desde tu dispositivo.',
  DOWNLOAD_INTERRUPTED: 'La descarga se interrumpió. Inténtalo de nuevo.'
}

export class MediaSourceError extends Error {
  constructor (readonly code: MediaSourceErrorCode) {
    super(MESSAGES[code])
    this.name = 'MediaSourceError'
  }
}
