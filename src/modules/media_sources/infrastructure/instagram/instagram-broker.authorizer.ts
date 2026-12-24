import {
  createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, randomUUID
} from 'node:crypto'
import jwt from 'jsonwebtoken'

import { MediaSourceError } from '../../domain/media-source'
import type {
 AuthorizationOwner, AuthorizationRequest, IssuedToken, MediaAuthorizer
} from '../../domain/ports'
import {
 type OutboundOptions, outboundRequest, type OutboundResponse
} from '../http/outbound-request'
import { mockOrigin } from './instagram-endpoints'

const DEFAULT_BROKER_URL = 'https://auth-broker-service.vercel.app'
const TTL_MS = 10 * 60_000
const MAX_PENDING = 200
const SEAL_INFO = 'pos-instagram-token-v1'

interface PendingAuthorization extends AuthorizationOwner {
  privateKey: KeyObject
  nonce: string
  installationId: string
  expiresAt: number
}

/**
 * Authorization through the central broker, the only place that knows the App Secret of Meta.
 * The private key that opens the token lives in this process and dies with the transaction: neither
 * the browser nor the desktop shell, which carry the result, can read it.
 */
export class InstagramBrokerAuthorizer implements MediaAuthorizer {
  private readonly pending = new Map<string, PendingAuthorization>()

  private readonly fallbackInstallationId = randomUUID()

  constructor (
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    private readonly request: (url: string, options: OutboundOptions) => Promise<OutboundResponse> = outboundRequest
  ) {}

  private get brokerOrigin (): string {
    return new URL(this.env.AUTH_BROKER_URL || DEFAULT_BROKER_URL).origin
  }

  async start (owner: AuthorizationOwner, input: AuthorizationRequest) {
    if (this.env.AUTH_BROKER_ENABLED !== 'true') throw new MediaSourceError('DISABLED')
    this.prune()
    if (this.pending.size >= MAX_PENDING) throw new MediaSourceError('BUSY')
    const transactionId = randomUUID()
    const nonce = randomBytes(32).toString('base64url')
    const installationId = this.env.POS_INSTALLATION_ID || this.fallbackInstallationId
    const keys = generateKeyPairSync('x25519')
    const origin = this.brokerOrigin
    let response: OutboundResponse

    try {
      response = await this.request(`${origin}/api/v1/instagram/transactions`, {
        method: 'POST',
        allow: url => url.origin === origin,
        json: {
          transactionId, installationId, nonce, publicKey: keys.publicKey.export({ format: 'jwk' }).x,
          returnOrigin: input.returnOrigin,
          ...(input.callbackUrl ? { callbackUrl: input.callbackUrl, callbackSecret: input.callbackSecret } : {})
        },
        maxBytes: 64 * 1024,
        timeoutMs: 8_000,
        allowLoopback: mockOrigin(this.env) !== null
      })
    } catch {
      throw new MediaSourceError('OFFLINE')
    }
    // 503: configured without Instagram credentials. 404: broker version without this integration.
    if (response.status === 503 || response.status === 404) throw new MediaSourceError('DISABLED')
    const body = this.parse(response)

    if (response.status !== 201 || !this.isAuthorizationUrl(body.authorizationUrl, transactionId)) {
      throw new MediaSourceError('PROVIDER_UNAVAILABLE')
    }
    const expiresAt = Date.now() + TTL_MS

    this.pending.set(transactionId, { ...owner, privateKey: keys.privateKey, nonce, installationId, expiresAt })

    return { transactionId, authorizationUrl: body.authorizationUrl, expiresAt: new Date(expiresAt).toISOString() }
  }

  complete (owner: AuthorizationOwner, transactionId: string, assertion: string): IssuedToken {
    this.prune()
    const transaction = this.pending.get(transactionId)

    // A foreign user or store learns nothing and does not burn the transaction.
    if (!transaction || transaction.userId !== owner.userId || transaction.storeId !== owner.storeId || assertion.length > 8192) {
      throw new MediaSourceError('AUTHORIZATION_FAILED')
    }
    const sealed = this.verify(assertion, transactionId, transaction)

    // Synchronous from the check to here: only one request can consume it.
    this.pending.delete(transactionId)

    return this.unseal(sealed, transactionId, transaction.privateKey)
  }

  private verify (assertion: string, transactionId: string, transaction: PendingAuthorization): string {
    const rawKey = this.env.AUTH_BROKER_SIGNING_PUBLIC_KEY?.trim()

    if (!rawKey) throw new MediaSourceError('DISABLED')
    try {
      const key = createPublicKey(rawKey.includes('BEGIN PUBLIC KEY') ? rawKey.replace(/\\n/g, '\n') : Buffer.from(rawKey, 'base64').toString('utf8'))
      const claims = jwt.verify(assertion, key, {
        algorithms: ['RS256'], issuer: this.brokerOrigin, audience: transaction.installationId, clockTolerance: 5
      }) as jwt.JwtPayload

      // `purpose`: a Google identity of the same broker is not an Instagram authorization.
      if (claims.purpose === 'INSTAGRAM' && claims.transaction_id === transactionId && claims.nonce === transaction.nonce &&
          typeof claims.sealed === 'string') return claims.sealed
    } catch { /* same answer for every invalid credential */ }
    throw new MediaSourceError('AUTHORIZATION_FAILED')
  }

  private unseal (sealed: string, transactionId: string, privateKey: KeyObject): IssuedToken {
    try {
      const raw = Buffer.from(sealed, 'base64url')
      const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw.subarray(0, 32).toString('base64url') }, format: 'jwk' })
      const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey, publicKey }), transactionId, SEAL_INFO, 32))
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(32, 44))

      decipher.setAAD(Buffer.from(transactionId))
      decipher.setAuthTag(raw.subarray(44, 60))
      const token = JSON.parse(Buffer.concat([decipher.update(raw.subarray(60)), decipher.final()]).toString('utf8')) as { accessToken?: unknown, expiresIn?: unknown }
      const expiresIn = Number(token.expiresIn)

      if (typeof token.accessToken === 'string' && token.accessToken && Number.isFinite(expiresIn) && expiresIn > 0) {
        return { accessToken: token.accessToken, expiresAt: new Date(Date.now() + expiresIn * 1000) }
      }
    } catch { /* handled below */ }
    throw new MediaSourceError('AUTHORIZATION_FAILED')
  }

  private parse (response: OutboundResponse): Record<string, unknown> {
    try { return JSON.parse(response.body.toString('utf8')) as Record<string, unknown> } catch { return {} }
  }

  private isAuthorizationUrl (raw: unknown, transactionId: string): raw is string {
    if (typeof raw !== 'string') return false
    try {
      const url = new URL(raw)
      const state = url.searchParams.get('state')

      return url.origin === this.brokerOrigin && url.pathname === `/authorize/${transactionId}` && !url.hash && Boolean(state) && String(state).length <= 4096
    } catch {
      return false
    }
  }

  private prune (): void {
    const now = Date.now()

    for (const [id, transaction] of this.pending) if (transaction.expiresAt <= now) this.pending.delete(id)
  }
}
