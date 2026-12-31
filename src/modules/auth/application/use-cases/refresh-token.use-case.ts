import { createHash, randomUUID } from 'node:crypto'

import { RefreshTokenEntity } from '../../domain/entities/refresh-token.entity'
import { RefreshTokenRepository } from '../../domain/repositories/refresh-token.repository'
import { currentAuthVersion, tokenAuthVersion } from '../../infrastructure/services/auth-version.service'
import { JwtTokenService } from '../../infrastructure/services/jwt-token.service'

export interface RefreshResult {
  accessToken: string
  refreshToken: string
  /** Seconds until the new refresh token expires (for cookie maxAge). */
  refreshExpiresInSeconds: number
  userId: string
  /** Family of the rotated token (links the session to the paired device it is used from). */
  familyId: string
}

/**
 * Error codes surfaced to the HTTP layer so it can map them to the right
 * status/response without leaking internal details.
 */
export type RefreshErrorCode =
  | 'NO_TOKEN'
  | 'INVALID'
  | 'EXPIRED'
  | 'REVOKED'
  | 'REUSED'

export class RefreshTokenError extends Error {
  constructor(public readonly code: RefreshErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'RefreshTokenError'
  }
}

/**
 * Hashes a refresh token before persistence/lookup. We never store the raw
 * token, so a DB leak does not expose usable refresh tokens.
 *
 * @param token - Raw refresh JWT.
 * @returns SHA-256 hex digest.
 */
export const hashRefreshToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex')

interface RefreshTokenPayload {
  sub?: string
  email?: string
  name?: string
  familyId?: string
  absExp?: number
  av?: number
}

/**
 * Handles the refresh-token rotation flow with reuse detection.
 *
 * Flow:
 * 1. Verify the refresh JWT signature/type/expiration.
 * 2. Look up the stored record by hash.
 * 3. If the record is missing -> invalid.
 * 4. If the record is already revoked -> REUSE: revoke the whole family.
 * 5. Otherwise rotate: revoke current, issue new access + refresh, persist the
 *    new one in the same family (sliding), enforcing the absolute cap.
 */
/**
 * Seconds during which an already-rotated refresh token is still accepted
 * (REFRESH_REUSE_GRACE_SECONDS, 0..120, default 30).
 *
 * Without it, two tabs refreshing at the same time — or a response lost on a
 * flaky connection — replay a token that was just rotated, which reuse
 * detection treated as theft: the whole family was revoked and every tab of
 * the user was logged out. Inside the window the replay gets a sibling token
 * of the same family instead; outside it, reuse detection applies as before.
 */
export const refreshReuseGraceSeconds = (env: NodeJS.ProcessEnv = process.env): number => {
  const value = Number(env.REFRESH_REUSE_GRACE_SECONDS)

  return Number.isFinite(value) && value >= 0 && value <= 120 ? Math.floor(value) : 30
}

export class RefreshTokenUseCase {
  private readonly reuseGraceMs: number

  constructor(
    private readonly refreshTokenRepository: RefreshTokenRepository,
    private readonly tokenService: JwtTokenService,
    options: { reuseGraceSeconds?: number } = {}
  ) {
    this.reuseGraceMs = (options.reuseGraceSeconds ?? refreshReuseGraceSeconds()) * 1000
  }

  /**
   * A rotated token replayed within the grace window, while the family is
   * still alive (its replacement was not revoked by logout/reuse/etc.).
   */
  private async isBenignReplay(stored: RefreshTokenEntity, now: Date): Promise<boolean> {
    if (stored.revokedReason !== 'rotated' || !stored.revokedAt) return false
    if (now.getTime() - stored.revokedAt.getTime() > this.reuseGraceMs) return false
    if (stored.absoluteExpiresAt.getTime() <= now.getTime()) return false
    if (!stored.replacedByHash) return false
    // The replacement may not be persisted yet when two refreshes race.
    const child = await this.refreshTokenRepository.findByHash(stored.replacedByHash)

    return !child || !child.revokedAt || child.revokedReason === 'rotated'
  }

  async execute(rawToken: string | null | undefined, userAgent?: string | null): Promise<RefreshResult> {
    if (!rawToken) {
      throw new RefreshTokenError('NO_TOKEN', 'Refresh token not provided')
    }

    // 1. Cryptographic verification (signature + type + exp).
    let payload: RefreshTokenPayload

    try {
      payload = this.tokenService.verifyRefresh<RefreshTokenPayload>(rawToken)
    } catch (err) {
      const message = err instanceof Error ? err.message : ''

      if (message.includes('expired')) {
        throw new RefreshTokenError('EXPIRED', 'Refresh token expired')
      }
      throw new RefreshTokenError('INVALID', 'Invalid refresh token')
    }

    const userId = String(payload.sub ?? '')

    if (!userId) {
      throw new RefreshTokenError('INVALID', 'Refresh token missing subject')
    }

    const tokenHash = hashRefreshToken(rawToken)
    const stored = await this.refreshTokenRepository.findByHash(tokenHash)

    // 3. Unknown token: never issued (or already pruned). Treat as invalid.
    if (!stored) {
      throw new RefreshTokenError('INVALID', 'Refresh token not recognized')
    }

    // 4. Reuse detection: a token that was already revoked/rotated is being
    //    presented again. This strongly suggests theft -> kill the family.
    const now = new Date()
    let benignReplay = false

    if (stored.isRevoked()) {
      benignReplay = await this.isBenignReplay(stored, now)
      if (!benignReplay) {
        await this.refreshTokenRepository.revokeFamily(stored.familyId, 'reuse')
        throw new RefreshTokenError('REUSED', 'Refresh token reuse detected')
      }
    } else if (!stored.isActive(now)) {
      await this.refreshTokenRepository.revoke(tokenHash, 'expired')
      throw new RefreshTokenError('EXPIRED', 'Refresh token expired')
    }

    // 5. Rotate within the same family, preserving the absolute cap.
    // Password change / account link invalidated every session of the user.
    const authVersion = await currentAuthVersion(userId)

    if (tokenAuthVersion(payload) !== authVersion) {
      await this.refreshTokenRepository.revokeFamily(stored.familyId, 'auth_version')
      throw new RefreshTokenError('REVOKED', 'Session revoked')
    }

    const familyId = stored.familyId
    const absoluteExpiresAt = stored.absoluteExpiresAt
    // Both tokens MUST carry the auth version: without `av` they belong to
    // version 0, so for any user whose version was bumped (password reset,
    // Google link…) the new access token was rejected right away and the next
    // refresh revoked the family -> the user was logged out ~15 min after login.
    const claims = {
      sub: userId,
      email: String(payload.email ?? ''),
      name: String(payload.name ?? ''),
      av: authVersion
    }
    const accessToken = this.tokenService.generate(claims)
    const newRefreshToken = this.tokenService.generateRefreshToken({ ...claims, familyId })
    const newRefreshHash = hashRefreshToken(newRefreshToken)
    const refreshExpiresInSeconds = this.tokenService.getRefreshExpiresInSeconds()
    let slidingExpiresAt = new Date(now.getTime() + refreshExpiresInSeconds * 1000)

    // Never let the sliding window exceed the absolute session cap.
    if (slidingExpiresAt.getTime() > absoluteExpiresAt.getTime()) {
      slidingExpiresAt = absoluteExpiresAt
    }

    // Persist the new token first, then revoke the old one pointing to it.
    // Consume first and atomically: two concurrent refreshes with the same
    // token cannot both obtain descendants (the loser is treated as reuse).
    // A benign replay was already consumed: it only gets a sibling token.
    if (!benignReplay) {
      const consumed = await this.refreshTokenRepository.consume(tokenHash, 'rotated', newRefreshHash)

      if (!consumed) {
        // Lost a race against a concurrent refresh of the same token.
        const current = await this.refreshTokenRepository.findByHash(tokenHash)

        if (!current || !(await this.isBenignReplay(current, now))) {
          await this.refreshTokenRepository.revokeFamily(familyId, 'reuse')
          throw new RefreshTokenError('REUSED', 'Refresh token reuse detected')
        }
      }
    }

    await this.refreshTokenRepository.create({
      userId,
      familyId,
      tokenHash: newRefreshHash,
      expiresAt: slidingExpiresAt,
      absoluteExpiresAt,
      userAgent: userAgent ?? null
    })

    return {
      accessToken,
      refreshToken: newRefreshToken,
      refreshExpiresInSeconds: Math.max(
        1,
        Math.floor((slidingExpiresAt.getTime() - now.getTime()) / 1000)
      ),
      userId,
      familyId
    }
  }
}

/**
 * Factory for a brand-new refresh-token family (used at login). Generates the
 * refresh JWT, persists its hash, and returns both the raw token and metadata.
 *
 * Kept here so login and refresh share the same hashing/family conventions.
 */
export const issueRefreshTokenForLogin = async (params: {
  refreshTokenRepository: RefreshTokenRepository
  tokenService: JwtTokenService
  userId: string
  email: string
  name: string
  userAgent?: string | null
  /** Absolute session lifetime in seconds (hard cap). Default 30 days. */
  absoluteLifetimeSeconds?: number
  /** Current auth version of the user (defaults to the stored one). */
  authVersion?: number
}): Promise<{ refreshToken: string; refreshExpiresInSeconds: number; familyId: string }> => {
  const {
    refreshTokenRepository,
    tokenService,
    userId,
    email,
    name,
    userAgent,
    absoluteLifetimeSeconds = 60 * 60 * 24 * 30
  } = params
  const authVersion = params.authVersion ?? await currentAuthVersion(userId)
  const familyId = randomUUID()
  const refreshToken = tokenService.generateRefreshToken({
    sub: userId,
    email,
    name,
    familyId,
    av: authVersion
  })
  const refreshExpiresInSeconds = tokenService.getRefreshExpiresInSeconds()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + refreshExpiresInSeconds * 1000)
  const absoluteExpiresAt = new Date(now.getTime() + absoluteLifetimeSeconds * 1000)

  await refreshTokenRepository.create({
    userId,
    familyId,
    tokenHash: hashRefreshToken(refreshToken),
    expiresAt,
    absoluteExpiresAt,
    userAgent: userAgent ?? null
  })

  return { refreshToken, refreshExpiresInSeconds, familyId }
}
