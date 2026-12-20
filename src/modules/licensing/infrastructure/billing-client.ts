import { randomUUID } from 'crypto'
import { request as httpRequest } from 'http'
import { request as httpsRequest } from 'https'

import { LicensingError } from '../domain/license'
import type { Jwks } from '../domain/permit'

import type { DeviceIdentity } from './device-identity'

/** Error answer of api_transactions: { error: { code, message } }. */
export class BillingHttpError extends Error {
  constructor (readonly status: number, readonly code: string | null, message: string) { super(message) }
}

export interface CatalogPrice {
  priceId: string
  planCode: string
  planName: string
  product: string
  label: string
  frequency: string
  interval: { unit: string, count: number }
  amountCents: number
  currency: string
  monthlyEquivalentCents: number
  savingsCents: number | null
  limits: Record<string, unknown>
  features: string[]
}

export interface BillingApi {
  jwks: () => Promise<Jwks>
  plans: () => Promise<CatalogPrice[]>
  enroll: (identity: DeviceIdentity, input: { assertion: string, deviceProof: string, store: { localStoreId: string, name: string } }) => Promise<{ storeId: string, ownerId: string }>
  activateTrial: (identity: DeviceIdentity) => Promise<{ permit: string }>
  entitlement: (identity: DeviceIdentity) => Promise<{ permit: string }>
  portalLink: (identity: DeviceIdentity, scope: 'PAY' | 'MANAGE') => Promise<{ code: string }>
  exchangePortalLink: (code: string) => Promise<{ token: string, expiresAt: string, storeId: string, scope: string }>
  owner: <T>(token: string, method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string) => Promise<T>
}

/** Service addresses are validated before an identity is sent to them. */
export const serviceBase = (input: string): string => {
  const url = new URL(input)
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('Dirección del servicio de suscripciones no permitida')
  }
  return url.toString().replace(/\/+$/, '')
}

const MAX_BODY = 256 * 1024
/** api_transactions accepts device tokens/proofs with at most 30 s of clock skew. */
const MAX_CLOCK_SKEW_MS = 30_000
export const CLOCK_SKEW_MESSAGE = 'La hora de este equipo está desfasada; corrígela para renovar la suscripción'

/** Minimal JSON client on http/https: the packaged backend runs Node 16 (no global fetch). */
const send = async (url: URL, method: 'GET' | 'POST', headers: Record<string, string>, payload: string | undefined, timeoutMs: number): Promise<{ status: number, json: unknown, date: string | null }> =>
  await new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = transport(url, {
      method,
      headers: { ...headers, ...(payload !== undefined ? { 'content-length': String(Buffer.byteLength(payload)) } : {}) },
      timeout: timeoutMs
    }, response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        text += chunk
        if (text.length > MAX_BODY) req.destroy(new Error('respuesta demasiado grande'))
      })
      response.on('end', () => {
        let json: unknown = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        resolve({ status: response.statusCode ?? 502, json, date: typeof response.headers.date === 'string' ? response.headers.date : null })
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(payload)
  })

/** Client of /api/v1/billing. Device calls are signed with the device key (short JWT, one-use jti). */
export const createBillingClient = (baseUrl: string, timeoutMs = 10_000): BillingApi => {
  const base = serviceBase(baseUrl)

  const deviceToken = (identity: DeviceIdentity): string => {
    const now = Math.floor(Date.now() / 1000)
    return identity.signJws({ iss: identity.installationId, aud: 'billing', jti: randomUUID(), iat: now, exp: now + 120 })
  }

  const call = async <T>(method: 'GET' | 'POST', path: string, options: { body?: unknown, bearer?: string, idempotencyKey?: string } = {}): Promise<T> => {
    let result: { status: number, json: unknown, date: string | null }
    try {
      result = await send(new URL(`${base}${path}`), method, {
        accept: 'application/json',
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
        ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {})
      }, options.body !== undefined ? JSON.stringify(options.body) : undefined, timeoutMs)
    } catch {
      throw new LicensingError('BILLING_UNAVAILABLE', 'No hay conexión con el servicio de suscripciones')
    }
    if (result.status < 200 || result.status >= 300) {
      // A 401 with this clock far from the server's: the device token was rejected for its iat/exp, not its key.
      const serverTime = result.date ? Date.parse(result.date) : NaN
      if (result.status === 401 && Number.isFinite(serverTime) && Math.abs(Date.now() - serverTime) > MAX_CLOCK_SKEW_MS) {
        throw new LicensingError('CONFLICT', CLOCK_SKEW_MESSAGE)
      }
      const error = (result.json as { error?: { code?: unknown } } | null)?.error
      throw new BillingHttpError(result.status, typeof error?.code === 'string' ? error.code : null, 'El servicio de suscripciones rechazó la solicitud')
    }
    return result.json as T
  }

  return {
    jwks: () => call<Jwks>('GET', '/jwks'),
    plans: async () => (await call<{ prices: CatalogPrice[] }>('GET', '/plans?product=POS')).prices,
    enroll: (identity, input) => call('POST', '/installations/enroll', {
      body: { ...input, installationId: identity.installationId, devicePublicKey: identity.publicKeyPem, product: 'POS' }
    }),
    activateTrial: identity => call('POST', '/device/trial', { bearer: deviceToken(identity), body: {} }),
    entitlement: identity => call('GET', '/device/entitlement', { bearer: deviceToken(identity) }),
    portalLink: (identity, scope) => call('POST', '/device/portal-link', { bearer: deviceToken(identity), body: { scope } }),
    exchangePortalLink: code => call('POST', '/auth/portal-link/exchange', { body: { code } }),
    owner: (token, method, path, body, idempotencyKey) => call(method, path, { bearer: token, body, idempotencyKey })
  }
}
