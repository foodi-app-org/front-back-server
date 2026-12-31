/**
 * @file jwt-token.service.ts
 * @description JWT token implementation of the TokenGenerator interface.
 */

import { createHmac, randomUUID } from 'node:crypto'
import jwt, { Secret, SignOptions } from 'jsonwebtoken'

import { TokenGenerator, TokenPayload } from '../../domain/interfaces/token-generator.interface'

/**
 * Discriminates the purpose of a JWT so an access token can never be used as a
 * refresh token (and vice versa), even if both are signed with the same key.
 */
export type TokenType = 'access' | 'refresh'

const ALGORITHM = 'HS256' as const
/**
 * The signing secret is mandatory in production: a predictable fallback
 * would let anyone forge sessions.
 */
const resolveSecret = (): string => {
  const secret = process.env.JWT_SECRET

  if (secret && secret.length >= 16) return secret
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set (>= 16 chars) in production.')
  }

  return secret || 'dev-only-insecure-jwt-secret'
}

/** Access-token lifetime in seconds: ACCESS_TOKEN_TTL_SECONDS (60..86400), default 900. */
export const accessTokenTtlSeconds = (env: NodeJS.ProcessEnv = process.env): number => {
  const value = Number(env.ACCESS_TOKEN_TTL_SECONDS)

  return Number.isFinite(value) && value >= 60 && value <= 86_400 ? Math.floor(value) : 15 * 60
}

export class JwtTokenService implements TokenGenerator {
  private readonly secret: Secret

  private readonly refreshSecret: Secret

  private readonly expiresIn: string

  private readonly refreshExpiresInSeconds: number

  constructor() {
    this.secret = resolveSecret()
    // Never share the access secret with refresh tokens: a refresh token must
    // not verify as an access token (and vice versa), even without `type`.
    this.refreshSecret = process.env.JWT_REFRESH_SECRET ||
      createHmac('sha256', String(this.secret)).update('pos:refresh-token').digest('hex')
    // Short-lived access token (default 15 min): the client refreshes it with
    // the HttpOnly refresh cookie. A stolen access token (e.g. via XSS, it is
    // mirrored in a JS-readable cookie) is only useful for minutes.
    this.expiresIn = String(accessTokenTtlSeconds())
    this.refreshExpiresInSeconds = Number(process.env.REFRESH_TOKEN_EXPIRY ?? 60 * 60 * 24 * 7)
  }

  /**
   * Generates a signed JWT token with the provided payload.
   * @param payload - The payload to include in the token.
   * @returns A signed JWT token.
   * @throws Error if the token generation fails.
   */
  generate(payload: TokenPayload, overrides?: { expiresInSeconds?: number }): string {
    try {
      const expiresIn = overrides?.expiresInSeconds ?? Number(this.expiresIn)
      const options: SignOptions = { expiresIn, algorithm: ALGORITHM }

      return jwt.sign({ ...payload, type: 'access' as TokenType }, this.secret, options)
    } catch (error) {
      throw new Error('Token generation failed: ' + (error as Error).message)
    }
  }

  /**
   * Verifies the provided token and returns the decoded payload.
   * @param token - The JWT token to verify.
   * @returns The decoded payload if the token is valid.
   * @throws Error if the token is invalid or expired.
   */
  verify<T = TokenPayload>(token: string): T {
    if (!token) throw new Error('Token must be provided.')
    let decoded: TokenPayload & { type?: TokenType }

    try {
      decoded = jwt.verify(token, this.secret, { algorithms: [ALGORITHM] }) as TokenPayload & { type?: TokenType }
    } catch {
      throw new Error('Invalid or expired token.')
    }
    // Only access tokens authenticate requests (legacy tokens had no type).
    if (decoded?.type !== undefined && decoded.type !== 'access') {
      throw new Error('Invalid token type.')
    }

    return decoded as T
  }

  /**
   * Generates a refresh token with a longer expiration time, signed with the
   * refresh secret and tagged with a `refresh` type claim.
   * @param payload - The payload to include in the refresh token.
   * @returns A signed JWT refresh token.
   */
  generateRefreshToken(payload: TokenPayload): string {
    try {
      const options: SignOptions = { expiresIn: this.refreshExpiresInSeconds, algorithm: ALGORITHM }

      // `jti` makes every refresh token unique even when generated within the
      // same second with an identical payload, so rotation always yields a new
      // token (and its hash differs), which reuse detection relies on.
      return jwt.sign(
        { ...payload, type: 'refresh' as TokenType, jti: randomUUID() },
        this.refreshSecret,
        options
      )
    } catch (error) {
      throw new Error('Refresh token generation failed: ' + (error as Error).message)
    }
  }

  /**
   * Verifies a refresh token with the refresh secret and enforces that the
   * `type` claim is `refresh`, so an access token can never be used to refresh.
   * @param token - The refresh JWT to verify.
   * @returns The decoded payload if valid.
   * @throws Error if the token is invalid, expired or not a refresh token.
   */
  verifyRefresh<T = TokenPayload>(token: string): T {
    if (!token) throw new Error('Refresh token must be provided.')
    const decoded = jwt.verify(token, this.refreshSecret, { algorithms: [ALGORITHM] }) as TokenPayload & { type?: TokenType }

    if (decoded?.type !== 'refresh') {
      throw new Error('Invalid token type.')
    }

    return decoded as T
  }

  /**
   * Refresh token lifetime in seconds (sliding window).
   * @returns Seconds until a freshly issued refresh token expires.
   */
  getRefreshExpiresInSeconds(): number {
    return this.refreshExpiresInSeconds
  }
}
