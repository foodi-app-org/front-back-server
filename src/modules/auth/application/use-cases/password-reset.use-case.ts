import { createHash, randomBytes } from 'node:crypto'

import type { EmailSenderPort } from '../../../../shared/infrastructure/mail/email-sender.port'
import type { Encrypter } from '../../domain/interfaces/encrypter.interface'
import { noopAudit, type SecurityAuditPort } from '../../domain/ports/security-audit.port'
import type { AccountRepository } from '../../domain/repositories/account.repository'
import type { PasswordResetRepository } from '../../domain/repositories/password-reset.repository'

export const RESET_TOKEN_TTL_MINUTES = 30
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 128

/** Only internal invitation paths survive the round trip (no open redirect). */
export const SAFE_NEXT = /^\/invitation\/[A-Za-z0-9_.%-]{1,220}$/

export const safeNext = (value: unknown): string | null =>
  typeof value === 'string' && SAFE_NEXT.test(value) ? value : null

export const hashResetToken = (token: string): string => createHash('sha256').update(token).digest('hex')

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,60}$/

export class PasswordPolicyError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'PasswordPolicyError'
  }
}

export const assertPasswordPolicy = (password: unknown, email?: string): string => {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new PasswordPolicyError(`La contraseña debe tener entre ${MIN_PASSWORD_LENGTH} y ${MAX_PASSWORD_LENGTH} caracteres.`)
  }
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) {
    throw new PasswordPolicyError('La contraseña no puede ser igual a tu correo.')
  }

  return password
}

export interface ResetEmail {
  to: string
  name: string
  url: string
  expiresMinutes: number
}

export interface ResetMailTemplates {
  resetLink (input: ResetEmail): { subject: string, html: string }
  passwordChanged (input: { name: string }): { subject: string, html: string }
}

/**
 * Requests a reset link. Always resolves the same way whether the email
 * exists or not (no enumeration); delivery runs in the background so the
 * response time does not reveal it either.
 */
export class RequestPasswordResetUseCase {
  constructor (
    private readonly accounts: AccountRepository,
    private readonly resets: PasswordResetRepository,
    private readonly mailer: EmailSenderPort,
    private readonly templates: ResetMailTemplates,
    private readonly baseUrl: () => string,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: SecurityAuditPort = noopAudit
  ) {}

  async execute (input: { email: unknown, next?: unknown, ip?: string | null }): Promise<void> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''

    if (!email || email.length > 254 || !email.includes('@')) return

    const work = this.deliver(email, safeNext(input.next), input.ip ?? null)

    // Fire-and-forget: constant response time for existing/unknown emails.
    work.catch(error => {
      console.error('[PasswordReset] delivery failed:', error instanceof Error ? error.message : error)
    })
  }

  /** Exposed for tests (awaitable). */
  async deliver (email: string, next: string | null, ip: string | null): Promise<boolean> {
    const account = await this.accounts.findByEmail(email)

    if (!account) return false

    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(this.now().getTime() + RESET_TOKEN_TTL_MINUTES * 60_000)

    await this.resets.issue({ userId: account.id, tokenHash: hashResetToken(token), expiresAt, requestIp: ip })
    await this.audit.record({ type: 'PASSWORD_RESET_REQUESTED', userId: account.id, ip, metadata: { channel: 'EMAIL' } })

    const url = `${this.baseUrl()}/reset-password/${token}${next ? `?next=${encodeURIComponent(next)}` : ''}`
    const message = this.templates.resetLink({ to: account.email, name: account.name, url, expiresMinutes: RESET_TOKEN_TTL_MINUTES })

    await this.mailer.send({ to: account.email, subject: message.subject, html: message.html })

    return true
  }
}

export class InvalidResetTokenError extends Error {
  constructor () {
    super('El enlace no es válido o ya venció. Solicita uno nuevo.')
    this.name = 'InvalidResetTokenError'
  }
}

/**
 * Sets a new password from a single-use link. Every session of the user is
 * revoked (auth version + refresh tokens); the user must sign in again.
 */
export class ResetPasswordUseCase {
  constructor (
    private readonly resets: PasswordResetRepository,
    private readonly accounts: AccountRepository,
    private readonly encrypter: Encrypter,
    private readonly mailer: EmailSenderPort,
    private readonly templates: ResetMailTemplates,
    private readonly onSessionsRevoked: (userId: string) => void,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: SecurityAuditPort = noopAudit
  ) {}

  async check (token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return false

    return await this.resets.isUsable(hashResetToken(token), this.now())
  }

  async execute (input: { token: unknown, password: unknown }): Promise<{ userId: string, email: string | null }> {
    if (typeof input.token !== 'string' || !TOKEN_PATTERN.test(input.token)) throw new InvalidResetTokenError()
    const password = assertPasswordPolicy(input.password)
    const result = await this.resets.consumeAndReset({
      tokenHash: hashResetToken(input.token),
      passwordHash: await this.encrypter.hash(password),
      now: this.now()
    })

    if (!result) throw new InvalidResetTokenError()

    this.onSessionsRevoked(result.userId)
    await this.audit.record({
      type: result.hadPassword ? 'PASSWORD_CHANGED' : 'PASSWORD_CREATED',
      userId: result.userId,
      metadata: { sessionsRevoked: true }
    })

    const account = await this.accounts.findById(result.userId)

    if (account) {
      const notice = this.templates.passwordChanged({ name: account.name })

      this.mailer.send({ to: account.email, subject: notice.subject, html: notice.html }).catch(() => undefined)
    }

    return { userId: result.userId, email: account?.email ?? null }
  }
}
