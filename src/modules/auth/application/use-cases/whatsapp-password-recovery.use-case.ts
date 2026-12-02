import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'

import { noopAudit, type SecurityAuditPort } from '../../domain/ports/security-audit.port'
import type { AccountRepository } from '../../domain/repositories/account.repository'
import type {
  RecoveryCandidate,
  RecoveryChallengeRepository,
  RecoveryDirectoryPort
} from '../../domain/repositories/password-recovery.repository'
import type { PasswordResetRepository } from '../../domain/repositories/password-reset.repository'
import { hashResetToken } from './password-reset.use-case'

export const RECOVERY_CODE_TTL_MINUTES = 5
export const RECOVERY_MAX_ATTEMPTS = 5
/** The reset token handed back after the code is verified (short: it is used right away). */
export const RECOVERY_RESET_TTL_MINUTES = 10

const OTP_PATTERN = /^\d{6}$/
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{40,60}$/

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const codeHashOf = (challengeHash: string, code: string): string => sha256(`${challengeHash}:${code}`)

const sameHash = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Digits only; 10-digit Colombian mobiles get the 57 prefix (same as invitations). */
export const normalizeRecoveryPhone = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  let digits = String(value).replace(/\D/g, '')
  if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}

/** "+57 ••• 4567": enough to recognize the number, not to read it. */
export const maskPhone = (phone: string): string => {
  const country = phone.length > 10 ? phone.slice(0, phone.length - 10) : ''
  return `${country ? `+${country} ` : ''}••• ${phone.slice(-4)}`
}

export const recoveryCodeText = (storeName: string, code: string): string =>
  `Tu código para restablecer la contraseña de ${storeName} es *${code}*. ` +
  `Vence en ${RECOVERY_CODE_TTL_MINUTES} minutos. Si no lo pediste, ignora este mensaje y no lo compartas con nadie.`

export type StartRecoveryResult =
  /** `sendsLeft`: codes the person can still request now; `attemptsLeft`: tries for this code. */
  | { status: 'CODE_SENT', challenge: string, maskedPhone: string, storeName: string, expiresAt: Date, sendsLeft: number, attemptsLeft: number }
  /**
   * Unknown email, the number does not belong to it, or it only matches a
   * pending invitation: same answer (no enumeration; anyone can invite).
   */
  | { status: 'NOT_MATCHED' }
  | { status: 'SUSPENDED' | 'REVOKED' | 'NO_SENDER', storeName: string }
  /** The store's number reached its hourly sending quota (nothing was sent). */
  | { status: 'RATE_LIMITED', storeName: string }
  | { status: 'SEND_FAILED', storeName: string }
  /** Too many codes sent to this account/number recently (nothing was sent). */
  | { status: 'TOO_MANY_REQUESTS', retryAfterMinutes: number }

export interface RecoveryThrottleResult { allowed: boolean, remaining: number, retryAfterSeconds: number }
/** Records a hit in a sliding window. Default: unlimited. */
export type RecoveryThrottle = (key: string, limit: number, windowMs: number) => Promise<RecoveryThrottleResult>

const HOUR_MS = 60 * 60_000
/**
 * Per-account and per-number caps, counted only when a code is about to be
 * sent: a typo in the number (NOT_MATCHED) must not lock the person out,
 * while guessing codes still needs a new message each time.
 */
export const RECOVERY_SEND_LIMITS = [
  { name: 'recovery-send:email', limit: 4, windowMs: HOUR_MS, of: 'email' },
  { name: 'recovery-send-day:email', limit: 8, windowMs: 24 * HOUR_MS, of: 'email' },
  { name: 'recovery-send:phone', limit: 4, windowMs: HOUR_MS, of: 'phone' }
] as const

export type VerifyRecoveryResult =
  | { status: 'VERIFIED', resetToken: string, expiresAt: Date }
  | { status: 'INVALID_CODE', attemptsLeft: number }
  | { status: 'EXPIRED' | 'LOCKED' }

/** Who can recover through a matching number, by priority. */
const CAN_RECOVER = new Set(['OWNER', 'ACTIVE'])
const BLOCKED_ORDER = ['SUSPENDED', 'REVOKED'] as const

/**
 * Password recovery without e-mail: the person proves the WhatsApp number
 * registered for them in a store (as owner or ACTIVE employee) by typing the
 * 6-digit code sent from that store's WhatsApp. A verified code yields a
 * regular single-use reset token, so the change itself reuses
 * ResetPasswordUseCase (revokes every session, audit, policy).
 *
 * Specific states (suspended, removed, no sender) are only revealed
 * once email + number match: knowing both is required to learn anything.
 */
export class WhatsappPasswordRecoveryUseCase {
  constructor (
    private readonly accounts: AccountRepository,
    private readonly directory: RecoveryDirectoryPort,
    private readonly challenges: RecoveryChallengeRepository,
    private readonly resets: PasswordResetRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: SecurityAuditPort = noopAudit,
    private readonly throttle: RecoveryThrottle = async () => ({ allowed: true, remaining: Number.MAX_SAFE_INTEGER, retryAfterSeconds: 0 })
  ) {}

  async start (input: { email: unknown, phone: unknown, ip?: string | null }): Promise<StartRecoveryResult> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const phone = normalizeRecoveryPhone(input.phone)
    if (!email || email.length > 254 || !email.includes('@') || !phone) return { status: 'NOT_MATCHED' }

    const account = await this.accounts.findByEmail(email)
    // Unknown e-mail: run the same directory lookup (with an id and e-mail that
    // match nothing: pending invitations of the address are not read) so the
    // response time does not reveal whether the account exists.
    const found = await this.directory.candidates({ userId: account?.id ?? randomUUID(), email: account ? email : '' })
    if (!account) return { status: 'NOT_MATCHED' }

    // A pending invitation proves nothing: any store owner can invite an
    // e-mail with their own number, so it must not reveal the account.
    const matches = found.filter(candidate => candidate.phone === phone && candidate.relation !== 'INVITED')
    if (matches.length === 0) return { status: 'NOT_MATCHED' }

    const usable = matches.filter(candidate => CAN_RECOVER.has(candidate.relation))
    if (usable.length === 0) {
      const blocked = BLOCKED_ORDER.find(relation => matches.some(candidate => candidate.relation === relation))!
      const store = matches.find(candidate => candidate.relation === blocked)!
      return { status: blocked, storeName: store.storeName }
    }

    let sendsLeft = Number.MAX_SAFE_INTEGER
    for (const rule of RECOVERY_SEND_LIMITS) {
      const key = `${rule.name}:${rule.of === 'email' ? email : phone}`
      const quota = await this.throttle(key, rule.limit, rule.windowMs)
      if (!quota.allowed) return { status: 'TOO_MANY_REQUESTS', retryAfterMinutes: Math.max(1, Math.ceil(quota.retryAfterSeconds / 60)) }
      sendsLeft = Math.min(sendsLeft, quota.remaining)
    }

    const ip = input.ip ?? null
    let lastNoSender: RecoveryCandidate | null = null
    let lastRateLimited: RecoveryCandidate | null = null

    for (const candidate of usable) {
      const challenge = randomBytes(32).toString('base64url')
      const challengeHash = sha256(challenge)
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const expiresAt = new Date(this.now().getTime() + RECOVERY_CODE_TTL_MINUTES * 60_000)

      const outcome = await this.directory.send(candidate.idStore, phone, recoveryCodeText(candidate.storeName, code))
      if (outcome === 'NO_SENDER') { lastNoSender = candidate; continue }
      if (outcome === 'RATE_LIMITED') { lastRateLimited = candidate; continue }
      // A failed send may still be delivered (timeout): never fall through to
      // another store (second message, N x timeout). Only when nothing was
      // sent (NO_SENDER, RATE_LIMITED) it moves on.
      if (outcome === 'FAILED') return { status: 'SEND_FAILED', storeName: candidate.storeName }

      await this.challenges.create({
        challengeHash,
        userId: account.id,
        idStore: candidate.idStore,
        phone,
        codeHash: codeHashOf(challengeHash, code),
        expiresAt,
        requestIp: ip
      })
      await this.audit.record({
        type: 'PASSWORD_RESET_REQUESTED',
        userId: account.id,
        idStore: candidate.idStore,
        ip,
        metadata: { channel: 'WHATSAPP' }
      })
      return {
        status: 'CODE_SENT',
        challenge,
        maskedPhone: maskPhone(phone),
        storeName: candidate.storeName,
        expiresAt,
        sendsLeft,
        attemptsLeft: RECOVERY_MAX_ATTEMPTS
      }
    }

    if (lastRateLimited) return { status: 'RATE_LIMITED', storeName: lastRateLimited.storeName }
    return { status: 'NO_SENDER', storeName: (lastNoSender ?? usable[0]).storeName }
  }

  async verify (input: { challenge: unknown, code: unknown, ip?: string | null }): Promise<VerifyRecoveryResult> {
    if (typeof input.challenge !== 'string' || !CHALLENGE_PATTERN.test(input.challenge)) return { status: 'EXPIRED' }

    const challengeHash = sha256(input.challenge)
    const row = await this.challenges.findByHash(challengeHash)
    const now = this.now()

    if (!row) return { status: 'EXPIRED' }
    if (row.attempts >= RECOVERY_MAX_ATTEMPTS) return { status: 'LOCKED' }
    if (row.consumedAt) return { status: 'EXPIRED' }
    if (new Date(row.expiresAt) <= now) return { status: 'EXPIRED' }

    // Reserve the attempt atomically BEFORE comparing: concurrent guesses can
    // never evaluate more than RECOVERY_MAX_ATTEMPTS codes.
    const attempts = await this.challenges.reserveAttempt(row.id, RECOVERY_MAX_ATTEMPTS)
    if (attempts === null) {
      const current = await this.challenges.findByHash(challengeHash)
      return current && current.attempts >= RECOVERY_MAX_ATTEMPTS ? { status: 'LOCKED' } : { status: 'EXPIRED' }
    }

    const valid = typeof input.code === 'string' &&
      OTP_PATTERN.test(input.code) &&
      sameHash(row.codeHash, codeHashOf(challengeHash, input.code))

    if (!valid) {
      const lock = attempts >= RECOVERY_MAX_ATTEMPTS
      if (lock) await this.challenges.lock(row.id, now)
      return lock ? { status: 'LOCKED' } : { status: 'INVALID_CODE', attemptsLeft: RECOVERY_MAX_ATTEMPTS - attempts }
    }

    // consume() and issue() are not one transaction on purpose: consume first
    // (single use under races); if issue() then fails the code is spent and
    // the person asks for a new one. Never a token without a consumed code.
    if (!(await this.challenges.consume(row.id, now))) return { status: 'EXPIRED' }

    const resetToken = randomBytes(32).toString('base64url')
    const expiresAt = new Date(now.getTime() + RECOVERY_RESET_TTL_MINUTES * 60_000)
    // The WhatsApp code proves the number, not the e-mail.
    await this.resets.issue({ userId: row.userId, tokenHash: hashResetToken(resetToken), expiresAt, requestIp: input.ip ?? null, provesEmail: false })
    await this.audit.record({
      type: 'PASSWORD_RESET_VERIFIED',
      userId: row.userId,
      idStore: row.idStore,
      ip: input.ip ?? null,
      metadata: { channel: 'WHATSAPP' }
    })

    return { status: 'VERIFIED', resetToken, expiresAt }
  }
}
