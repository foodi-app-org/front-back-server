import {
 createPublicKey, type JsonWebKey, type KeyObject
} from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { get } from 'node:https'
import jwt from 'jsonwebtoken'

import {
  type GoogleIdentity,
  type GoogleIdTokenVerifier,
  GoogleVerificationError
} from '../../domain/interfaces/google-id-token-verifier.interface'

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_ISSUERS: [string, ...string[]] = ['accounts.google.com', 'https://accounts.google.com']

/** Returns the public key for a `kid` (injectable for tests). */
export type KeyProvider = (kid: string) => Promise<KeyObject | null>

/** Client IDs (audiences) accepted for this backend. */
export const googleClientIds = (): string[] =>
  [
    process.env.GOOGLE_CLIENT_IDS,
    process.env.GOOGLE_CLIENT_ID,
    process.env.NEXT_PUBLIC_CLIENT_ID_LOGIN_GOOGLE
  ]
    .filter(Boolean)
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter(Boolean)

/** Google JWKS with in-memory cache honoring Cache-Control max-age. */
export const googleJwksKeyProvider = (): KeyProvider => {
  let keys = new Map<string, KeyObject>()
  let expiresAt = 0
  let inflight: Promise<void> | null = null
  const refresh = async (): Promise<void> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5_000)

    try {
      // The packaged backend runs on Node 16, where global fetch is not enabled.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(GOOGLE_CERTS_URL, { signal: controller.signal }, resolve).once('error', reject)
      })

      if (response.statusCode !== 200) {
        response.destroy()
        throw new Error(`JWKS HTTP ${response.statusCode}`)
      }
      let json = ''

      response.setEncoding('utf8')
      for await (const chunk of response) {
        json += chunk
        if (json.length > 128 * 1024) throw new Error('JWKS response too large')
      }
      const body = JSON.parse(json) as { keys?: Array<JsonWebKey & { kid?: string }> }
      const next = new Map<string, KeyObject>()

      for (const jwk of body.keys ?? []) {
        if (jwk.kid && jwk.kty === 'RSA')
          next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }))
      }
      const maxAge = Number(
        /max-age=(\d+)/.exec(response.headers['cache-control'] ?? '')?.[1] ?? 3600
      )

      keys = next
      expiresAt = Date.now() + Math.min(Math.max(maxAge, 60), 86_400) * 1000
    } finally {
      clearTimeout(timer)
    }
  }

  return async (kid: string) => {
    if (Date.now() >= expiresAt || !keys.has(kid)) {
      inflight ??= refresh().finally(() => {
        inflight = null
      })
      await inflight
    }

    return keys.get(kid) ?? null
  }
}

/**
 * Verifies Google ID tokens: RS256 signature with Google's keys (by kid),
 * audience = our client IDs, issuer = Google, exp/iat, sub and
 * email_verified. Any failure is GOOGLE_TOKEN_INVALID (no details leaked).
 */
export class GoogleJwksVerifier implements GoogleIdTokenVerifier {
  constructor(
    private readonly keyProvider: KeyProvider = googleJwksKeyProvider(),
    private readonly audiences: () => string[] = googleClientIds
  ) {}

  async verify(idToken: string): Promise<GoogleIdentity> {
    const audiences = this.audiences()

    if (audiences.length === 0) {
      throw new GoogleVerificationError(
        'GOOGLE_NOT_CONFIGURED',
        'El inicio de sesión con Google no está configurado.'
      )
    }

    if (typeof idToken !== 'string' || idToken.length > 4096 || idToken.split('.').length !== 3) {
      throw new GoogleVerificationError('GOOGLE_TOKEN_INVALID', 'Credencial de Google inválida.')
    }

    const header = jwt.decode(idToken, { complete: true })?.header

    if (!header || header.alg !== 'RS256' || !header.kid) {
      throw new GoogleVerificationError('GOOGLE_TOKEN_INVALID', 'Credencial de Google inválida.')
    }

    const key = await this.keyProvider(header.kid).catch(() => null)

    if (!key) {
      throw new GoogleVerificationError('GOOGLE_TOKEN_INVALID', 'Credencial de Google inválida.')
    }

    let claims: jwt.JwtPayload

    try {
      claims = jwt.verify(idToken, key, {
        algorithms: ['RS256'],
        audience: audiences as [string, ...string[]],
        issuer: GOOGLE_ISSUERS,
        clockTolerance: 30
      }) as jwt.JwtPayload
    } catch {
      throw new GoogleVerificationError(
        'GOOGLE_TOKEN_INVALID',
        'Credencial de Google inválida o vencida.'
      )
    }

    if (typeof claims.iat === 'number' && claims.iat * 1000 > Date.now() + 60_000) {
      throw new GoogleVerificationError('GOOGLE_TOKEN_INVALID', 'Credencial de Google inválida.')
    }

    const subject = typeof claims.sub === 'string' ? claims.sub.trim() : ''
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''

    if (!subject || !email) {
      throw new GoogleVerificationError('GOOGLE_TOKEN_INVALID', 'Credencial de Google incompleta.')
    }

    const emailVerified = claims.email_verified === true || claims.email_verified === 'true'

    if (!emailVerified) {
      throw new GoogleVerificationError(
        'GOOGLE_EMAIL_NOT_VERIFIED',
        'Tu correo de Google no está verificado.'
      )
    }

    return {
      subject,
      email,
      emailVerified,
      name:
        typeof claims.name === 'string' && claims.name.trim()
          ? claims.name.trim()
          : email.split('@')[0],
      picture: typeof claims.picture === 'string' ? claims.picture : null,
      nonce: typeof claims.nonce === 'string' ? claims.nonce : undefined
    }
  }
}
