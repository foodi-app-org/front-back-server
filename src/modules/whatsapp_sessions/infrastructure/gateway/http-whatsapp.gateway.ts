import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

import type {
  RemoteSessionState,
  SendResult,
  WhatsappGatewayPort
} from '../../domain/whatsapp-gateway.port'

const UNAVAILABLE: RemoteSessionState = { status: 'unavailable', qr: null, phone: null }

const TIMEOUT_MS = Number(process.env.WHATSAPP_SERVICE_TIMEOUT_MS ?? 8000)

/** Local microservice by default in development; explicit in production. */
const DEFAULT_URL = process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3001'

/**
 * HTTP adapter for ms-whatsapp-notifications (`/api/v1/sessions`).
 *
 * Env:
 *  - WHATSAPP_SERVICE_URL   base URL of the microservice (e.g. http://localhost:3001)
 *  - WHATSAPP_SERVICE_TOKEN shared secret sent as `x-api-key`
 */
export class HttpWhatsappGateway implements WhatsappGatewayPort {
  constructor (
    private readonly baseUrl = (process.env.WHATSAPP_SERVICE_URL || DEFAULT_URL).replace(/\/+$/, ''),
    private readonly token = process.env.WHATSAPP_SERVICE_TOKEN ?? ''
  ) {}

  private async request<T> (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<{ status: number, data: T | null }> {
    if (!this.baseUrl) return { status: 503, data: null }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

    try {
      const url = new URL(`${this.baseUrl}${path}`)
      const request = url.protocol === 'https:' ? httpsRequest : httpRequest
      return await new Promise((resolve, reject) => {
        const outgoing = request(url, {
          method,
          signal: controller.signal,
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
          response.on('error', reject)
          response.on('end', () => {
            let data: T | null = null
            try { data = JSON.parse(json) as T } catch { /* The response may have no JSON body. */ }
            resolve({ status: response.statusCode ?? 503, data })
          })
        })
        outgoing.on('error', reject)
        outgoing.end(body === undefined ? undefined : JSON.stringify(body))
      })
    } catch {
      return { status: 503, data: null }
    } finally {
      clearTimeout(timer)
    }
  }

  private toState (data: Partial<RemoteSessionState> | null): RemoteSessionState {
    if (!data?.status) return UNAVAILABLE
    return { status: data.status, qr: data.qr ?? null, phone: data.phone ?? null }
  }

  async start (sessionId: string): Promise<RemoteSessionState> {
    const { status, data } = await this.request<RemoteSessionState>('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/start`)
    return status < 300 ? this.toState(data) : UNAVAILABLE
  }

  async status (sessionId: string): Promise<RemoteSessionState> {
    const { status, data } = await this.request<RemoteSessionState>('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}`)
    if (status === 404) return { status: 'disconnected', qr: null, phone: null }
    return status < 300 ? this.toState(data) : UNAVAILABLE
  }

  async send (sessionId: string, phone: string, message: string): Promise<SendResult> {
    const { status, data } = await this.request<{ error?: string }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/send`,
      { phone, message }
    )

    if (status < 300) return { ok: true }

    const detail = data?.error ?? 'No fue posible enviar el mensaje por WhatsApp.'

    if (status === 400) return { ok: false, reason: 'INVALID_PHONE', message: detail }
    if (status === 404) return { ok: false, reason: 'NUMBER_NOT_ON_WHATSAPP', message: detail }
    if (status === 409) return { ok: false, reason: 'SESSION_NOT_READY', message: detail }
    if (status === 503) return { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'El servicio de WhatsApp no está disponible.' }

    return { ok: false, reason: 'UNKNOWN', message: detail }
  }

  async logout (sessionId: string): Promise<void> {
    await this.request('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/logout`)
  }
}
