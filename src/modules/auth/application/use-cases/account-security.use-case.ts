import { randomBytes } from 'node:crypto'

import type { IdentityProofAction } from '../../domain/identity-proof'
import type { SecurityAuditPort } from '../../domain/ports/security-audit.port'
import type { AccountRecord, AccountRepository } from '../../domain/repositories/account.repository'
import type { PasswordResetRepository } from '../../domain/repositories/password-reset.repository'
import type { UserSecurityRepository } from '../../domain/repositories/user-security.repository'
import { hashResetToken } from './password-reset.use-case'
import { RECOVERY_RESET_TTL_MINUTES } from './whatsapp-password-recovery.use-case'

export type AccountSecurityCode = 'NOT_CONFIRMED' | 'LOCKED' | 'NOT_FOUND' | 'UNAVAILABLE'

export class AccountSecurityError extends Error {
  constructor (readonly code: AccountSecurityCode, message: string, readonly status: number) {
    super(message)
    this.name = 'AccountSecurityError'
  }
}

/** Con qué confirma la persona que es ella: Google (prueba de un solo uso) o su contraseña actual. */
export interface AccountConfirmation { proof?: unknown, password?: unknown }

export interface AccountSecurityView {
  email: string
  hasPassword: boolean
}

interface Deps {
  accounts: AccountRepository
  security: UserSecurityRepository
  resets: PasswordResetRepository
  audit: SecurityAuditPort
  consumeProof: (proof: unknown, scope: { userId: string, action: 'PASSWORD', resource: string, storeId: null }) => boolean
  /** `true` si la contraseña es la de la cuenta. Lanza si no se pudo comprobar. */
  verifyPassword: (account: AccountRecord, password: string) => Promise<boolean>
  /** Gasta un intento de contraseña de la cuenta. `null` si queda cupo; si no, minutos de espera. */
  reservePasswordAttempt: (email: string) => Promise<number | null>
  clearPasswordAttempts: (email: string) => Promise<void>
  now?: () => Date
}

/**
 * Seguridad de la propia cuenta con la sesión abierta. Cada cambio exige confirmar la identidad: la sesión del POS sola no
 * basta. Google pide elegir la cuenta y no ofrece exigir su clave otra vez, así que quien tenga abiertas la sesión del POS y
 * la de Google podría confirmar. Por eso, si la cuenta tiene contraseña, Google solo sirve para recuperarla: eso cierra
 * todas las sesiones y no pasa inadvertido.
 */
export class AccountSecurityService {
  constructor (private readonly deps: Deps) {}

  private async account (userId: string): Promise<AccountRecord> {
    const account = await this.deps.accounts.findById(userId)

    if (!account) throw new AccountSecurityError('NOT_FOUND', 'No encontramos tu cuenta.', 404)

    return account
  }

  async view (userId: string): Promise<AccountSecurityView> {
    const [account, state] = await Promise.all([this.account(userId), this.deps.security.get(userId)])

    return { email: account.email, hasPassword: state.passwordSetAt !== null }
  }

  /** Lo que no deja rastro visible para el dueño exige la contraseña en cuanto existe. */
  async acceptsGoogle (userId: string, action: IdentityProofAction): Promise<boolean> {
    return action === 'PASSWORD' || (await this.deps.security.get(userId)).passwordSetAt === null
  }

  /**
   * Crear o cambiar la contraseña. Entrega un token de restablecimiento normal: la pantalla, la política, el cierre de
   * sesiones y la auditoría son los mismos de la recuperación.
   */
  async issuePasswordToken (userId: string, confirmation: AccountConfirmation, ip: string | null): Promise<{ resetToken: string }> {
    const provedByGoogle = await this.confirm(userId, confirmation)
    const resetToken = randomBytes(32).toString('base64url')
    const expiresAt = new Date((this.deps.now?.() ?? new Date()).getTime() + RECOVERY_RESET_TTL_MINUTES * 60_000)

    await this.deps.resets.issue({ userId, tokenHash: hashResetToken(resetToken), expiresAt, requestIp: ip, provesEmail: provedByGoogle })
    await this.deps.audit.record({ type: 'PASSWORD_RESET_VERIFIED', userId, actorId: userId, ip, metadata: { channel: provedByGoogle ? 'GOOGLE' : 'PASSWORD' } })

    return { resetToken }
  }

  /** Devuelve `true` si confirmó con Google y `false` si fue con la contraseña. */
  private async confirm (userId: string, { proof, password }: AccountConfirmation): Promise<boolean> {
    if (proof) {
      if (this.deps.consumeProof(proof, { userId, action: 'PASSWORD', resource: '', storeId: null })) return true
      throw new AccountSecurityError('NOT_CONFIRMED', 'La confirmación con Google venció o ya se usó. Confirma otra vez.', 403)
    }
    if (typeof password !== 'string' || !password || password.length > 200) {
      throw new AccountSecurityError('NOT_CONFIRMED', 'Confirma que eres tú con Google o con tu contraseña actual.', 403)
    }
    const account = await this.account(userId)
    const wait = await this.deps.reservePasswordAttempt(account.email)

    if (wait !== null) throw new AccountSecurityError('LOCKED', `Demasiados intentos. Espera ${wait} min y vuelve a intentarlo.`, 429)
    const valid = await this.deps.verifyPassword(account, password).catch(() => {
      throw new AccountSecurityError('UNAVAILABLE', 'No pudimos comprobar tu contraseña en este momento. Inténtalo de nuevo.', 503)
    })

    if (!valid) throw new AccountSecurityError('NOT_CONFIRMED', 'La contraseña actual no es correcta.', 403)
    await this.deps.clearPasswordAttempts(account.email)

    return false
  }
}
