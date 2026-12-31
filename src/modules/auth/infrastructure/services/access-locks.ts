import { authRateLimiter, type RateLimiter } from '../../../../shared/infrastructure/security/rate-limiter'
import { normalizeRecoveryPhone, RECOVERY_SEND_LIMITS } from '../../application/use-cases/whatsapp-password-recovery.use-case'

/** Password login attempts per e-mail (used by the /password route). */
export const LOGIN_EMAIL_LIMIT = { name: 'login:email', limit: 8, windowMs: 15 * 60_000 } as const

export type AccessLockReason = 'RECOVERY_CODES' | 'PASSWORD_ATTEMPTS'

export interface AccessLock {
  reason: AccessLockReason
  /** When the person can try again. */
  retryAt: Date
}

interface LockRule { reason: AccessLockReason, key: string, limit: number, windowMs: number }

const rulesFor = (email: string | null | undefined, phone: string | null | undefined): LockRule[] => {
  const mail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  const number = normalizeRecoveryPhone(phone)
  const rules: LockRule[] = []

  if (mail) rules.push({ reason: 'PASSWORD_ATTEMPTS', key: `${LOGIN_EMAIL_LIMIT.name}:${mail}`, limit: LOGIN_EMAIL_LIMIT.limit, windowMs: LOGIN_EMAIL_LIMIT.windowMs })
  for (const rule of RECOVERY_SEND_LIMITS) {
    const value = rule.of === 'email' ? mail : number

    if (value) rules.push({ reason: 'RECOVERY_CODES', key: `${rule.name}:${value}`, limit: rule.limit, windowMs: rule.windowMs })
  }

  return rules
}

/**
 * Locks caused by retries on an account: too many password attempts, or too
 * many WhatsApp recovery codes. Google sign-in is never locked by these.
 * One entry per reason, with the latest time it frees up.
 */
export const readAccessLocks = async (
  email: string | null | undefined,
  phone: string | null | undefined,
  limiter: RateLimiter = authRateLimiter,
  now: () => number = () => Date.now()
): Promise<AccessLock[]> => {
  const byReason = new Map<AccessLockReason, number>()

  for (const rule of rulesFor(email, phone)) {
    const state = await limiter.peek(rule.key, rule.limit, rule.windowMs)

    if (!state.blocked) continue
    const retryAt = now() + state.retryAfterSeconds * 1000

    byReason.set(rule.reason, Math.max(byReason.get(rule.reason) ?? 0, retryAt))
  }

  return [...byReason].map(([reason, retryAt]) => ({ reason, retryAt: new Date(retryAt) }))
}

/** After a successful login, forget the password attempts for that account. */
export const clearLoginAttempts = async (email: string, limiter: RateLimiter = authRateLimiter): Promise<void> => {
  const mail = email.trim().toLowerCase()

  if (mail) await limiter.clear([`${LOGIN_EMAIL_LIMIT.name}:${mail}`])
}

/** Clears every retry counter of the account (owner action, audited by the caller). */
export const clearAccessLocks = async (
  email: string | null | undefined,
  phone: string | null | undefined,
  limiter: RateLimiter = authRateLimiter
): Promise<void> => {
  await limiter.clear(rulesFor(email, phone).map(rule => rule.key))
}
