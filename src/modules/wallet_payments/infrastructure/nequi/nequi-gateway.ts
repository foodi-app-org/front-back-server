import { randomBytes } from 'node:crypto'

import type {
 GenerateResult, ProviderAccess, ReverseResult, WalletGateway
} from '../../domain/ports'
import {
 fromProviderAmount, type ProviderStatus, toProviderAmount, type WalletEnvironment
} from '../../domain/wallet-payment'
import {
 httpsTransport, type Transport, type TransportReply
} from './https-transport'

/**
 * Pagos con QR code v2 de Nequi. Contrato: especificación publicada en el portal de desarrolladores
 * (`assets/api-docs/NequiGateway-QR-Payments.json`, versión 2026-03-09) y token (`NequiGateway-Cognito-OAuth2.json`).
 * Hosts fijos: ni la configuración ni una respuesta pueden desviar credenciales a otro servidor.
 */
const HOSTS: Record<WalletEnvironment, { api: string, oauth: string }> = {
  QA: { api: 'https://api.sandbox.nequi.com', oauth: 'https://oauth.sandbox.nequi.com' },
  PRODUCTION: { api: 'https://api.nequi.com', oauth: 'https://oauth.nequi.com' }
}
const SERVICES = {
  generateCodeQR: { path: '/payments/v2/-services-paymentservice-generatecodeqr', name: 'PaymentsService', version: '1.2.0' },
  getStatusPayment: { path: '/payments/v2/-services-paymentservice-getstatuspayment', name: 'PaymentsService', version: '1.0.0' },
  reverseTransaction: { path: '/payments/v2/-services-reverseservices-reversetransaction', name: 'reverseServices', version: '1.0.0' }
} as const

type Operation = keyof typeof SERVICES
type Json = Record<string, unknown>
type Call = { kind: 'ANSWER', code: string, body: Json } | { kind: 'REFUSED' | 'NOT_SENT' | 'UNCERTAIN', code: string }

const PENDING = '33'
const PAID = '35'
const CANCELLED = '10-455'
const TOKEN_MARGIN_MS = 60_000
/** Pausa propia tras un HTTP 429: el contrato no publica su límite ni cuánto esperar. */
const THROTTLE_MS = 60_000
const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
/** Lo único del proveedor que llega a registros y base: corto y sin caracteres de control. */
const safeCode = (value: unknown): string => text(value).replace(/[^\w.-]/g, '').slice(0, 40) || 'EMPTY'
const parse = (body: string): Json | null => { try { return object(JSON.parse(body)) } catch { return null } }
const messageId = (): string => randomBytes(5).toString('hex')

export class NequiGateway implements WalletGateway {
  private readonly tokens = new Map<string, { value: string, untilMs: number }>()

  private readonly pausedUntil = new Map<string, number>()

  constructor (private readonly transport: Transport = httpsTransport, private readonly now: () => number = Date.now) {}

  private throttled (accountId: string, status: number): boolean {
    if (status === 429) this.pausedUntil.set(accountId, this.now() + THROTTLE_MS)

    return status === 429
  }

  private async token (access: ProviderAccess, renew = false): Promise<{ value: string } | Exclude<Call, { kind: 'ANSWER' }>> {
    const known = this.tokens.get(access.accountId)

    if (!renew && known && known.untilMs > this.now()) return known
    const { clientId, clientSecret } = access.credentials
    const reply = await this.transport(`${HOSTS[access.environment].oauth}/oauth2/token?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: ''
    })

    // Sin token la operación no llegó a pedirse: repetir es seguro.
    if (reply.kind !== 'REPLY') return { kind: 'NOT_SENT', code: `TOKEN_${reply.code}` }
    // Demasiadas solicitudes no dice nada de las claves: no se rechazan.
    if (reply.status >= 500 || this.throttled(access.accountId, reply.status)) return { kind: 'NOT_SENT', code: `TOKEN_HTTP_${reply.status}` }
    const body = parse(reply.body)
    const value = text(body?.access_token)
    const seconds = Number(body?.expires_in)

    if (reply.status !== 200 || !value) return { kind: 'REFUSED', code: `TOKEN_HTTP_${reply.status}` }
    const token = { value, untilMs: this.now() + (Number.isFinite(seconds) ? seconds * 1000 : 0) - TOKEN_MARGIN_MS }

    this.tokens.set(access.accountId, token)

    return token
  }

  private async call (access: ProviderAccess, operation: Operation, element: string, payload: Json, retried = false): Promise<Call> {
    if ((this.pausedUntil.get(access.accountId) ?? 0) > this.now()) return { kind: 'NOT_SENT', code: 'THROTTLED' }
    const token = await this.token(access, retried)

    if (!('value' in token)) return token
    const service = SERVICES[operation]
    const id = messageId()
    const reply: TransportReply = await this.transport(`${HOSTS[access.environment].api}${service.path}`, {
      headers: { Authorization: `Bearer ${token.value}`, 'x-api-key': access.credentials.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        RequestMessage: {
          RequestHeader: {
            Channel: 'PQR03-C001', RequestDate: new Date(this.now()).toISOString(), MessageID: id, ClientID: 'POS',
            Destination: { ServiceName: service.name, ServiceOperation: operation, ServiceRegion: 'C001', ServiceVersion: service.version }
          },
          RequestBody: { any: { [element]: payload } }
        }
      })
    })

    if (reply.kind !== 'REPLY') return reply
    // El token pudo revocarse antes de vencer; una sola renovación.
    if (reply.status === 401 && !retried) return await this.call(access, operation, element, payload, true)
    if (reply.status === 401 || reply.status === 403) return { kind: 'REFUSED', code: `HTTP_${reply.status}` }
    this.throttled(access.accountId, reply.status)
    if (reply.status !== 200) return { kind: 'UNCERTAIN', code: `HTTP_${reply.status}` }
    const message = object(parse(reply.body)?.ResponseMessage)
    const header = object(message.ResponseHeader)
    const code = text(object(header.Status).StatusCode)

    if (!code) return { kind: 'UNCERTAIN', code: 'MALFORMED' }
    // La respuesta debe ser de esta petición: un cruce no puede acreditar.
    if (text(header.MessageID) !== id) return { kind: 'UNCERTAIN', code: 'MESSAGE_ID_MISMATCH' }

    return { kind: 'ANSWER', code: safeCode(code), body: object(object(message.ResponseBody).any) }
  }

  async probe (access: ProviderAccess): Promise<{ ok: boolean, code: string }> {
    const token = await this.token(access, true)

    return 'value' in token ? { ok: true, code: 'TOKEN_OK' } : { ok: false, code: token.code }
  }

  async generate (access: ProviderAccess, input: { reference: string, amountMinor: bigint }): Promise<GenerateResult> {
    const answer = await this.call(access, 'generateCodeQR', 'generateCodeQRRQ', { code: access.merchantCode, value: toProviderAmount(input.amountMinor), reference1: input.reference })

    if (answer.kind === 'REFUSED') return { kind: 'REJECTED', code: answer.code }
    if (answer.kind !== 'ANSWER') return { kind: 'UNAVAILABLE', code: answer.code }
    if (answer.code !== '0') return { kind: 'REJECTED', code: answer.code }
    const { qrValue, transactionId } = object(answer.body.generateCodeQRRS)

    return text(qrValue) && text(transactionId) && text(qrValue).length <= 1000 && text(transactionId).length <= 100
      ? { kind: 'CREATED', qrValue: text(qrValue), transactionId: text(transactionId) }
      : { kind: 'UNAVAILABLE', code: 'MALFORMED' }
  }

  async status (access: ProviderAccess, qrValue: string): Promise<ProviderStatus> {
    const answer = await this.call(access, 'getStatusPayment', 'getStatusPaymentRQ', { qrValue })

    if (answer.kind !== 'ANSWER') return { kind: 'UNAVAILABLE', code: answer.code }
    if (answer.code === CANCELLED) return { kind: 'CANCELLED', code: CANCELLED }
    if (answer.code !== '0') return { kind: 'UNKNOWN', code: answer.code }
    const payment = object(answer.body.getStatusPaymentRS)
    const status = safeCode(payment.status)

    if (status === PENDING) return { kind: 'PENDING', code: PENDING }
    if (status !== PAID) return { kind: 'UNKNOWN', code: `STATUS_${status}` }
    const externalId = text(payment.trnId)

    return { kind: 'PAID', code: PAID, amountMinor: fromProviderAmount(payment.value), externalId: externalId && externalId.length <= 100 ? externalId : null }
  }

  async reverse (access: ProviderAccess, input: { qrValue: string, amountMinor: bigint, phone: string }): Promise<ReverseResult> {
    const answer = await this.call(access, 'reverseTransaction', 'reversionRQ', { qrValue: input.qrValue, phoneNumber: input.phone, value: toProviderAmount(input.amountMinor), code: access.merchantCode })

    if (answer.kind === 'REFUSED') return { kind: 'REJECTED', code: answer.code }
    if (answer.kind !== 'ANSWER') return { kind: answer.kind, code: answer.code }

    return { kind: answer.code === '0' ? 'REVERSED' : 'REJECTED', code: answer.code }
  }
}
