import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

import type { WhatsappAddressBookEntry } from '../../domain/client-directory.port'
import type {
  CampaignResult,
  CancelLinkResult,
  ContactsResult,
  LogoutResult,
  OutgoingImage,
  RemoteLogoutResult,
  RemoteSessionState,
  SendResult,
  WhatsappGatewayPort
} from '../../domain/whatsapp-gateway.port'

const UNAVAILABLE: RemoteSessionState = { status: 'unavailable', qr: null, phone: null }
const envMs = (name: string, fallback: number): number => {
  const value = Number(process.env[name])

  return Number.isFinite(value) && value > 0 ? value : fallback
}
/**
 * Per-operation timeouts. `start` waits server-side up to SESSION_START_WAIT_MS
 * (5 s) for a QR, so it gets more room than a status read. `send` covers the
 * recipient lookup, one browser recovery and the provider send.
 */
const TIMEOUTS = {
  status: envMs('WHATSAPP_SERVICE_TIMEOUT_MS', 8000),
  start: envMs('WHATSAPP_START_TIMEOUT_MS', 12_000),
  send: envMs('WHATSAPP_SEND_TIMEOUT_MS', 120_000),
  logout: envMs('WHATSAPP_LOGOUT_TIMEOUT_MS', 30_000),
  // The service only creates the campaign and answers 202: it does not wait for the sends.
  campaign: envMs('WHATSAPP_CAMPAIGN_TIMEOUT_MS', 15_000),
  // The service reads the whole address book from the browser (up to 60 s).
  contacts: envMs('WHATSAPP_CONTACTS_TIMEOUT_MS', 70_000)
}
/**
 * Base URL of the microservice, shared by the HTTP gateway and the event relay.
 * Local microservice by default in development; explicit in production ('' = none).
 */
const optionalText = (value: unknown): value is string | null => value === null || typeof value === 'string'
/** Only well-formed entries reach the backend; anything else from the service is dropped. */
const isAddressBookEntry = (value: unknown): value is WhatsappAddressBookEntry => {
  const entry = value as Partial<WhatsappAddressBookEntry> | null

  return typeof entry?.phone === 'string' && /^\d{7,15}$/.test(entry.phone) &&
    optionalText(entry.name) && optionalText(entry.pushname) && typeof entry.saved === 'boolean'
}

export const whatsappServiceBaseUrl = (): string =>
  (process.env.WHATSAPP_SERVICE_URL || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3001')).replace(/\/+$/, '')

/**
 * `unreachable`: nothing reached the service (safe to report as not sent).
 * `timeout`: the request was delivered but no answer arrived (outcome unknown).
 */
type Transport<T> =
  | { kind: 'response', status: number, data: T | null }
  | { kind: 'unreachable' }
  | { kind: 'timeout' }

const SESSION_FIELDS = ['phase', 'linked', 'qrGeneration', 'qrIssuedAt', 'nextRetryAt', 'lastErrorKind', 'health', 'messages'] as const

/**
 * HTTP adapter for ms-whatsapp-notifications (`/api/v1/sessions`).
 *
 * Env:
 *  - WHATSAPP_SERVICE_URL   base URL of the microservice (e.g. http://localhost:3001)
 *  - WHATSAPP_SERVICE_TOKEN shared secret sent as `x-api-key`
 */
export class HttpWhatsappGateway implements WhatsappGatewayPort {
  constructor (
    private readonly baseUrl = whatsappServiceBaseUrl(),
    private readonly token = process.env.WHATSAPP_SERVICE_TOKEN ?? ''
  ) {}

  private async request<T> (
    method: 'GET' | 'POST',
    path: string,
    timeoutMs: number,
    body?: unknown
  ): Promise<Transport<T>> {
    if (!this.baseUrl) return { kind: 'unreachable' }

    const url = new URL(`${this.baseUrl}${path}`)
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest

    return await new Promise((resolve) => {
      let settled = false
      let delivered = false
      const finish = (result: Transport<T>): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const outgoing = request(url, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(this.token ? { 'x-api-key': this.token } : {})
        }
      }, (response) => {
        let json = ''

        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          json += chunk
          if (json.length > 128 * 1024) response.destroy(new Error('WhatsApp response too large'))
        })
        response.on('error', () => { finish({ kind: 'timeout' }) })
        response.on('end', () => {
          let data: T | null = null

          try { data = JSON.parse(json) as T } catch { /* The response may have no JSON body. */ }
          finish({ kind: 'response', status: response.statusCode ?? 503, data })
        })
      })
      const timer = setTimeout(() => {
        outgoing.destroy(new Error('timeout'))
        finish(delivered ? { kind: 'timeout' } : { kind: 'unreachable' })
      }, timeoutMs)

      outgoing.on('error', (error: NodeJS.ErrnoException) => {
        // A refused connection never reached the service, even if end() already flushed its local buffer.
        const refused = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error.code ?? '')
        finish(refused || !delivered ? { kind: 'unreachable' } : { kind: 'timeout' })
      })
      outgoing.end(body === undefined ? undefined : JSON.stringify(body), () => { delivered = true })
    })
  }

  private toState (data: Partial<RemoteSessionState> | null): RemoteSessionState {
    if (!data?.status) return UNAVAILABLE
    const state: RemoteSessionState = { status: data.status, qr: data.qr ?? null, phone: data.phone ?? null }
    const source = data as Record<string, unknown>
    const target = state as unknown as Record<string, unknown>

    for (const field of SESSION_FIELDS) {
      if (source[field] !== undefined) target[field] = source[field]
    }

    return state
  }

  async start (sessionId: string): Promise<RemoteSessionState> {
    const result = await this.request<RemoteSessionState>('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/start`, TIMEOUTS.start)

    if (result.kind === 'response' && result.status < 300) return this.toState(result.data)
    // The start may still be running in the service: report "connecting", not a failure.
    if (result.kind === 'timeout') return { status: 'connecting', qr: null, phone: null }

    return UNAVAILABLE
  }

  async status (sessionId: string): Promise<RemoteSessionState> {
    const result = await this.request<RemoteSessionState>('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}`, TIMEOUTS.status)

    if (result.kind !== 'response') return UNAVAILABLE
    if (result.status === 404) return { status: 'disconnected', qr: null, phone: null, phase: 'stopped' }

    return result.status < 300 ? this.toState(result.data) : UNAVAILABLE
  }

  async send (sessionId: string, phone: string, message: string, image?: OutgoingImage): Promise<SendResult> {
    const result = await this.request<{ error?: string, code?: string }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/send`,
      TIMEOUTS.send,
      { phone, message, ...(image ? { image } : {}) }
    )

    if (result.kind === 'unreachable') {
      return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible.' }
    }
    if (result.kind === 'timeout') {
      return { ok: false, reason: 'UNCONFIRMED', message: 'No se pudo confirmar el envío. Verifica en WhatsApp antes de reenviarlo.' }
    }

    const { status, data } = result

    if (status < 300) return { ok: true }

    const detail = data?.error ?? 'No fue posible enviar el mensaje por WhatsApp.'

    if (data?.code === 'UNCONFIRMED' || status === 504) return { ok: false, reason: 'UNCONFIRMED', message: detail }
    if (status === 400 && data?.code === 'INVALID_INPUT') return { ok: false, reason: 'INVALID_INPUT', message: detail }
    if (status === 400) return { ok: false, reason: 'INVALID_PHONE', message: detail }
    if (status === 404) return { ok: false, reason: 'NUMBER_NOT_ON_WHATSAPP', message: detail }
    if (status === 409) return { ok: false, reason: 'SESSION_NOT_READY', message: detail }
    if (status === 503) return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible.' }

    return { ok: false, reason: 'UNKNOWN', message: detail }
  }

  async sendCampaign (sessionId: string, phones: string[], message: string, name?: string, image?: OutgoingImage): Promise<CampaignResult> {
    const result = await this.request<{ error?: string, code?: string, campaignId?: number, totalContacts?: number, queued?: number }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/campaign`,
      TIMEOUTS.campaign,
      { phones, message, ...(name ? { name } : {}), ...(image ? { image } : {}) }
    )

    if (result.kind === 'unreachable') {
      return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible. La campaña no se creó.' }
    }
    if (result.kind === 'timeout') {
      // It may have been created and be sending: never resend blindly.
      return { ok: false, reason: 'UNCONFIRMED', message: 'El servicio de WhatsApp no confirmó la campaña. Revisa los mensajes enviados antes de repetirla.' }
    }

    const { status, data } = result

    if (status < 300 && typeof data?.campaignId === 'number') {
      return { ok: true, campaignId: data.campaignId, totalContacts: data.totalContacts ?? phones.length, queued: data.queued ?? phones.length }
    }

    const detail = data?.error ?? 'No fue posible crear la campaña de WhatsApp.'

    if (status === 409 && data?.code === 'CAMPAIGN_RUNNING') return { ok: false, reason: 'CAMPAIGN_RUNNING', message: detail }
    if (status === 409) return { ok: false, reason: 'SESSION_NOT_READY', message: detail }
    if (status === 400) return { ok: false, reason: 'INVALID_INPUT', message: detail }
    if (status === 503) return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible. La campaña no se creó.' }
    // 2xx without an id or 5xx: the outcome is unknown.
    if (status < 300 || status >= 500) return { ok: false, reason: 'UNCONFIRMED', message: 'El servicio de WhatsApp no confirmó la campaña. Revisa los mensajes enviados antes de repetirla.' }

    return { ok: false, reason: 'UNKNOWN', message: detail }
  }

  async listContacts (sessionId: string): Promise<ContactsResult> {
    const result = await this.request<{ error?: string, code?: string, contacts?: unknown }>(
      'GET',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/contacts`,
      TIMEOUTS.contacts
    )

    // Read-only: a timeout is safe to retry.
    if (result.kind !== 'response') {
      return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no respondió al leer los contactos. Inténtalo de nuevo.' }
    }
    const { status, data } = result

    if (status === 200 && Array.isArray(data?.contacts)) {
      return { ok: true, contacts: data.contacts.filter(isAddressBookEntry) }
    }
    if (status === 409) return { ok: false, reason: 'SESSION_NOT_READY', message: data?.error ?? 'El WhatsApp del comercio no está conectado.' }
    if (status === 503) return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible.' }

    return { ok: false, reason: 'UNKNOWN', message: data?.error ?? 'No fue posible leer los contactos de WhatsApp.' }
  }

  async cancelLink (sessionId: string): Promise<CancelLinkResult> {
    const result = await this.request<{ cancelled?: boolean, session?: Partial<RemoteSessionState> }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/cancel`,
      TIMEOUTS.status
    )

    if (result.kind === 'unreachable') {
      return { ok: false, message: 'El servicio de WhatsApp no responde: no hay ninguna vinculación en curso que cancelar.' }
    }
    if (result.kind === 'timeout') {
      return { ok: false, message: 'El servicio de WhatsApp no confirmó la cancelación. Espera unos segundos y revisa el estado.' }
    }
    const { status, data } = result

    if (status < 300 && typeof data?.cancelled === 'boolean') {
      return { ok: true, cancelled: data.cancelled, state: this.toState(data.session ?? null) }
    }
    // A service from before this operation has no such route.
    if (status === 404) return { ok: false, message: 'Esta versión del servicio de WhatsApp no permite cancelar. El código QR vence solo en unos minutos.' }

    return { ok: false, message: 'No se pudo cancelar la vinculación. Inténtalo de nuevo.' }
  }

  async logout (sessionId: string): Promise<LogoutResult> {
    const result = await this.request<{ success?: boolean, remote?: RemoteLogoutResult, localRemoved?: boolean }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/logout`,
      TIMEOUTS.logout
    )

    if (result.kind === 'unreachable') {
      return { ok: false, message: 'El servicio de WhatsApp no respondió. La vinculación no se modificó.' }
    }
    if (result.kind === 'timeout') {
      return { ok: false, message: 'El servicio de WhatsApp no confirmó la desvinculación. Revisa el estado de la sesión y Dispositivos vinculados en tu teléfono.' }
    }
    // The service already stopped the session (and may have unlinked it on
    // WhatsApp); only the local credentials could not be removed.
    if (result.data?.localRemoved === false) {
      return { ok: false, message: 'Se cerró la sesión, pero no fue posible eliminar las credenciales de WhatsApp de este equipo. Puede que ya se haya desvinculado: revisa Dispositivos vinculados en tu teléfono.' }
    }
    const unconfirmed = 'El servicio de WhatsApp no confirmó la desvinculación. Revisa el estado de la sesión y Dispositivos vinculados en tu teléfono.'

    // Unexpected server error: it may have failed midway.
    if (result.status >= 500 && result.status !== 503) return { ok: false, message: unconfirmed }
    // Rejected before acting (auth, validation, service not ready): nothing changed.
    if (result.status >= 300) {
      return { ok: false, message: `El servicio de WhatsApp rechazó la solicitud (HTTP ${result.status}). La vinculación no se modificó.` }
    }
    if (result.data?.success === false) return { ok: false, message: unconfirmed }

    // Older service versions answer { success: true } only.
    return { ok: true, remote: result.data?.remote ?? 'confirmed' }
  }
}
