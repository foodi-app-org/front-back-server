import {
 createHash, createHmac, randomBytes, randomInt, timingSafeEqual
} from 'node:crypto'

import { Op } from 'sequelize'
import { BRAND_NAME } from '@shared/constants/brand'

import { resolveMembership, type StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import type { EmailSenderPort } from '../../../shared/infrastructure/mail/email-sender.port'
import type { AccessEventsPort } from '../../../shared/infrastructure/realtime/access-events'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import { hashResetToken } from '../../auth/application/use-cases/password-reset.use-case'
import type { CreateTemporarySessionUseCase, RevokeTemporarySessionUseCase } from '../../auth/application/use-cases/temporary-session.use-case'
import { maskPhone, normalizeRecoveryPhone } from '../../auth/application/use-cases/whatsapp-password-recovery.use-case'
import type { SecurityAuditPort } from '../../auth/domain/ports/security-audit.port'
import type { AccountRepository } from '../../auth/domain/repositories/account.repository'
import type { PasswordResetRepository } from '../../auth/domain/repositories/password-reset.repository'
import type { TemporarySessionRepository } from '../../auth/domain/repositories/temporary-session.repository'
import type { UserSecurityRepository } from '../../auth/domain/repositories/user-security.repository'
import { EmployeeError } from '../domain/errors/employee.error'
import { EmployeeStatus, SequelizeEmployeeModel } from '../infrastructure/db/sequelize/models/sequelize-employee.model'
import {
  AccessCodeStatus,
  SequelizeEmployeeAccessCodeModel
} from '../infrastructure/db/sequelize/models/sequelize-employee-access.model'
import type { EmployeesService } from './employees.service'
import type { PasswordAttempts } from './invitation-acceptance.service'

/* ------------------------------------------------------------------ */
/* Policy                                                              */
/* ------------------------------------------------------------------ */

const clamp = (value: number, min: number, max: number, fallback: number): number =>
  Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback

export const ACCESS_QR_TTL_SECONDS = clamp(Number(process.env.EMPLOYEE_QR_TTL_SECONDS ?? 120), 30, 900, 120)
export const CHALLENGE_MINUTES = 5
export const MAX_CHALLENGE_ATTEMPTS = 5
export const PASSWORD_SETUP_MINUTES = 15

/** 32 random bytes in base64url → exactly 43 chars (256 bits). */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const CLAIM_PATTERN = TOKEN_PATTERN
const OTP_PATTERN = /^\d{6}$/
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const otpKey = (): string => process.env.OTP_SECRET || process.env.JWT_SECRET || 'dev-only-otp-secret'
const otpHash = (codeId: string, code: string): string =>
  createHmac('sha256', otpKey()).update(`${codeId}:${code}`).digest('hex')
const sameHash = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')

  return left.length === right.length && timingSafeEqual(left, right)
}

export const maskEmail = (email: string): string => {
  const [user, domain] = email.split('@')

  if (!user || !domain) return '***'
  const visible = user.length <= 2 ? user[0] : `${user[0]}${user[1]}`

  return `${visible}${'*'.repeat(Math.max(3, user.length - visible.length))}@${domain}`
}

const firstName = (name: string | null | undefined): string => String(name ?? '').trim().split(/\s+/)[0] ?? ''

type CodeRow = SequelizeEmployeeAccessCodeModel

const codes = () => SequelizeEmployeeAccessCodeModel.schema('public')

export interface AccessQrView {
  codeId: string
  status: AccessCodeStatus
  expiresAt: Date
  ttlSeconds: number
  /** Someone started the email verification for this code. */
  claimed: boolean
  redeemedAt: Date | null
  revokedAt: Date | null
  sessionActive: boolean
  sessionExpiresAt: Date | null
}

export interface GeneratedAccessQr extends AccessQrView {
  /** One-time link encoded in the QR (only returned at generation). */
  url: string
  employeeName: string
  roleName: string
  storeName: string
}

interface AdminDeps {
  access: StoreMembership
  employees: EmployeesService
  audit: SecurityAuditPort
  sessions: TemporarySessionRepository
  revokeSessions: RevokeTemporarySessionUseCase
  events?: AccessEventsPort
  baseUrl: () => string
  now?: () => Date
  ttlSeconds?: number
}

/** Effective status: a GENERATED code past its window is EXPIRED (persisted once). */
const settleExpiry = async (row: CodeRow, now: Date, audit: SecurityAuditPort): Promise<AccessCodeStatus> => {
  if (row.status !== AccessCodeStatus.GENERATED) return row.status

  const challengeOpen = row.claimHash && row.challengeExpiresAt && new Date(row.challengeExpiresAt) > now

  if (new Date(row.expiresAt) > now || challengeOpen) return row.status

  const [changed] = await codes().update(
    { status: AccessCodeStatus.EXPIRED },
    { where: { id: row.id, status: AccessCodeStatus.GENERATED } }
  )

  if (changed === 1) {
    await audit.record({ type: 'EMPLOYEE_QR_EXPIRED', userId: row.userId, idStore: row.idStore, metadata: { codeId: row.id, eId: row.eId } })
  }
  row.status = AccessCodeStatus.EXPIRED

  return AccessCodeStatus.EXPIRED
}
const storeName = async (idStore: string): Promise<string> => {
  const store = await models.Store.schema('public').findOne({ attributes: ['storeName'], where: { idStore }, raw: true }) as { storeName?: string } | null

  return store?.storeName ?? ''
}

/* ------------------------------------------------------------------ */
/* Admin side (RBAC: employees.update / employees.read)                */
/* ------------------------------------------------------------------ */

abstract class AdminUseCase {
  protected readonly now: () => Date

  constructor (protected readonly deps: AdminDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  /** Strict tenant check: a code is only visible from its own store. */
  protected async findCode (codeId: unknown): Promise<CodeRow> {
    const row = typeof codeId === 'string' && codeId.length <= 36
      ? await codes().findOne({ where: { id: codeId, idStore: this.deps.access.idStore } })
      : null

    if (!row) throw new EmployeeError('ACCESS_CODE_INVALID', 'El acceso temporal no existe.')

    return row
  }

  protected async view (row: CodeRow): Promise<AccessQrView> {
    const status = await settleExpiry(row, this.now(), this.deps.audit)
    const session = row.sessionId ? await this.deps.sessions.findById(row.sessionId) : null
    const sessionActive = Boolean(session && !session.revokedAt && session.expiresAt > this.now())

    return {
      codeId: row.id,
      status,
      expiresAt: new Date(row.expiresAt),
      ttlSeconds: Math.max(0, Math.round((new Date(row.expiresAt).getTime() - new Date(row.createdAt).getTime()) / 1000)),
      claimed: Boolean(row.claimHash) && status === AccessCodeStatus.GENERATED,
      redeemedAt: row.redeemedAt ? new Date(row.redeemedAt) : null,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
      sessionActive,
      sessionExpiresAt: session ? session.expiresAt : null
    }
  }
}

export class GenerateEmployeeAccessQRUseCase extends AdminUseCase {
  async execute (eId: string): Promise<GeneratedAccessQr> {
    const { access, audit } = this.deps
    const employee = await this.deps.employees.manageableEmployee(eId)

    if (employee.status !== EmployeeStatus.ACTIVE || Number(employee.eState) !== 1 || !employee.idUser) {
      throw new EmployeeError('EMPLOYEE_NOT_ACTIVE', 'Solo puedes generar accesos para empleados activos.')
    }

    const membership = await resolveMembership(employee.idUser, access.idStore)

    if (!membership || membership.isOwner || membership.eId !== employee.eId) {
      throw new EmployeeError('EMPLOYEE_NOT_ACTIVE', 'El empleado no tiene un rol activo en este comercio.')
    }

    const now = this.now()
    const ttlSeconds = this.deps.ttlSeconds ?? ACCESS_QR_TTL_SECONDS
    // Regenerating invalidates every previous pending code of the employee.
    const previous = await codes().findAll({
      attributes: ['id'],
      where: { idStore: access.idStore, eId: employee.eId, status: AccessCodeStatus.GENERATED },
      raw: true
    }) as Array<{ id: string }>

    if (previous.length > 0) {
      await codes().update(
        { status: AccessCodeStatus.REVOKED, revokedAt: now },
        { where: { id: previous.map(row => row.id), status: AccessCodeStatus.GENERATED } }
      )
      for (const row of previous) {
        await audit.record({ type: 'EMPLOYEE_QR_REVOKED', userId: employee.idUser, actorId: access.userId, idStore: access.idStore, metadata: { codeId: row.id, reason: 'REGENERATED' } })
      }
    }

    const token = randomBytes(32).toString('base64url')
    const row = await codes().create({
      idStore: access.idStore,
      eId: employee.eId,
      userId: employee.idUser,
      tokenHash: sha256(token),
      status: AccessCodeStatus.GENERATED,
      expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
      createdBy: access.userId,
      createdAt: now,
      updatedAt: now
    } as never)

    await audit.record({
      type: 'EMPLOYEE_QR_GENERATED',
      userId: employee.idUser,
      actorId: access.userId,
      idStore: access.idStore,
      metadata: { codeId: row.id, eId: employee.eId, ttlSeconds }
    })

    return {
      ...(await this.view(row)),
      url: `${this.deps.baseUrl()}/access/${token}`,
      employeeName: employee.name ?? employee.eEmail ?? '',
      roleName: membership.role?.name ?? '',
      storeName: await storeName(access.idStore)
    }
  }
}

export class GetEmployeeAccessQRStatusUseCase extends AdminUseCase {
  async execute (codeId: string): Promise<AccessQrView> {
    return await this.view(await this.findCode(codeId))
  }
}

export class RevokeEmployeeAccessQRUseCase extends AdminUseCase {
  async execute (codeId: string): Promise<AccessQrView> {
    const { access, audit } = this.deps
    const row = await this.findCode(codeId)
    const now = this.now()

    if (row.status === AccessCodeStatus.GENERATED || row.status === AccessCodeStatus.REDEEMED) {
      const [changed] = await codes().update(
        { status: AccessCodeStatus.REVOKED, revokedAt: now },
        { where: { id: row.id, status: row.status } }
      )

      if (changed === 1) {
        await audit.record({ type: 'EMPLOYEE_QR_REVOKED', userId: row.userId, actorId: access.userId, idStore: access.idStore, metadata: { codeId: row.id, reason: 'MANUAL' } })
      }
    }

    // Revoking the QR also ends the session it opened, right away.
    const revoked = await this.deps.revokeSessions.execute(
      { sourceId: row.id },
      { reason: 'qr_revoked', actorId: access.userId, userId: row.userId, idStore: access.idStore }
    )

    for (const sessionId of revoked) {
      await this.deps.events?.publish({ userId: row.userId, idStore: access.idStore, kind: 'REVOKED', reason: 'SESSION_REVOKED', sessionId })
    }

    await row.reload()

    return await this.view(row)
  }
}

/* ------------------------------------------------------------------ */
/* Employee side (public: the token + an identity proof)              */
/* ------------------------------------------------------------------ */

export type AccessProof =
  | { method: 'SESSION' }
  | { method: 'PASSWORD', password: string }
  | { method: 'EMAIL_CODE', claim: string, code: string }

export interface AccessPreview {
  status: AccessCodeStatus | 'INVALID'
  storeName: string
  roleName: string
  employeeName: string
  expiresAt: Date | null
  /** Signed in (global session) as the employee: can continue directly. */
  sessionMatches: boolean
  /** Signed in as someone else (e.g. the admin who generated it). */
  sessionMismatch: boolean
  methods: { session: boolean, password: boolean, emailCode: boolean, whatsappCode: boolean }
  maskedEmail: string | null
  maskedPhone: string | null
  claimed: boolean
  /** The store requires paired devices and this one is not: it must be paired before continuing. */
  devicePairingRequired: boolean
}

/** Device pairing as the redemption needs it (implemented by the device_pairing module). */
export interface AccessDevicePort {
  /** Paired device to link the session to; throws `DevicePairingRequired` when the store requires one. */
  admit (idStore: string): Promise<string | null>
  needsPairing (idStore: string): Promise<boolean>
  linkTemporarySession (pairedDeviceId: string | null, sessionId: string): Promise<void>
}

export class DevicePairingRequired extends Error {}

interface RedemptionDeps {
  accounts: AccountRepository
  security: UserSecurityRepository
  hasher: { compare (plain: string, hash: string): Promise<boolean> }
  /** Password attempts of the account, shared with the login: a new QR does not give new guesses. */
  attempts?: PasswordAttempts
  mailer: EmailSenderPort
  audit: SecurityAuditPort
  createSession: CreateTemporarySessionUseCase
  resets: PasswordResetRepository
  now?: () => Date
  /** Real e-mail delivery configured (SMTP). Without it the e-mail code is not offered. */
  emailEnabled?: () => boolean
  /** Sends from the store's own WhatsApp (code to the number the store registered). */
  whatsapp?: { send (idStore: string, phone: string, text: string): Promise<'SENT' | 'NO_SENDER' | 'RATE_LIMITED' | 'FAILED'> }
}

export type ChallengeChannel = 'EMAIL' | 'WHATSAPP'

export interface RedeemResult {
  token: string
  expiresAt: Date
  idStore: string
  storeName: string
  user: { id: string, email: string, name: string }
  hasPassword: boolean
  /** Only after an email challenge (identity proven) for accounts without a password. */
  passwordSetupToken: string | null
}

/** Paired device id (or null); an unpaired device of a store that requires pairing is refused. */
const admitDevice = async (device: AccessDevicePort | undefined, idStore: string): Promise<string | null> => {
  if (!device) return null
  try {
    return await device.admit(idStore)
  } catch (error) {
    if (error instanceof DevicePairingRequired) {
      throw new EmployeeError('DEVICE_NOT_PAIRED', 'Este dispositivo no está vinculado al comercio. Vincúlalo con el código que te muestra el administrador.')
    }
    throw error
  }
}
const INVALID = (): EmployeeError => new EmployeeError('ACCESS_CODE_INVALID', 'El código QR no es válido.')
const statusError = (status: AccessCodeStatus): EmployeeError => {
  if (status === AccessCodeStatus.REDEEMED) return new EmployeeError('ACCESS_CODE_USED', 'Este código QR ya fue utilizado. Pide uno nuevo.')
  if (status === AccessCodeStatus.REVOKED) return new EmployeeError('ACCESS_CODE_REVOKED', 'Este código QR fue revocado.')

  return new EmployeeError('ACCESS_CODE_EXPIRED', 'Este código QR venció. Pide uno nuevo.')
}

export class RedeemEmployeeAccessQRUseCase {
  private readonly now: () => Date

  constructor (private readonly deps: RedemptionDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  private emailEnabled (): boolean {
    return this.deps.emailEnabled ? this.deps.emailEnabled() : true
  }

  private async findByToken (token: unknown): Promise<CodeRow | null> {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null

    return await codes().findOne({ where: { tokenHash: sha256(token) } })
  }

  async preview (token: unknown, sessionUserId: string | null, device?: AccessDevicePort): Promise<AccessPreview> {
    const row = await this.findByToken(token)
    const empty: AccessPreview = {
      status: 'INVALID', storeName: '', roleName: '', employeeName: '', expiresAt: null,
      sessionMatches: false, sessionMismatch: false, methods: { session: false, password: false, emailCode: false, whatsappCode: false }, maskedEmail: null, maskedPhone: null, claimed: false, devicePairingRequired: false
    }

    if (!row) return empty

    const status = await settleExpiry(row, this.now(), this.deps.audit)
    const account = await this.deps.accounts.findById(row.userId)

    if (!account) return empty

    const state = await this.deps.security.get(row.userId)
    const membership = await resolveMembership(row.userId, row.idStore)
    const employee = await SequelizeEmployeeModel.schema(getTenantName(row.idStore)).findOne({ attributes: ['name', 'ePhone'], where: { eId: row.eId }, raw: true }) as { name?: string, ePhone?: string | null } | null
    const emailCode = this.emailEnabled() && Boolean(state.emailVerifiedAt)
    const phone = this.deps.whatsapp ? normalizeRecoveryPhone(employee?.ePhone) : null

    return {
      status,
      storeName: await storeName(row.idStore),
      roleName: membership?.role?.name ?? '',
      employeeName: firstName(employee?.name ?? account.name),
      expiresAt: new Date(row.expiresAt),
      sessionMatches: sessionUserId === row.userId,
      sessionMismatch: Boolean(sessionUserId) && sessionUserId !== row.userId,
      methods: {
        session: sessionUserId === row.userId,
        password: Boolean(state.passwordSetAt),
        emailCode,
        whatsappCode: Boolean(phone)
      },
      maskedEmail: emailCode ? maskEmail(account.email) : null,
      maskedPhone: phone ? maskPhone(phone) : null,
      claimed: Boolean(row.claimHash),
      devicePairingRequired: status === AccessCodeStatus.GENERATED && device ? await device.needsPairing(row.idStore) : false
    }
  }

  /**
   * Sends a 6-digit code to the employee's VERIFIED email, or (without an
   * e-mail provider) from the store's WhatsApp to the number the store
   * registered for this employee, and binds the QR to this device (claim
   * secret). A second device cannot start another one.
   */
  async startChallenge (token: unknown, claim?: unknown, ip?: string | null, channel: ChallengeChannel = 'EMAIL', device?: AccessDevicePort): Promise<{ claim: string, destination: string, expiresAt: Date, channel: ChallengeChannel }> {
    const row = await this.findByToken(token)

    if (!row) throw INVALID()

    const now = this.now()
    const status = await settleExpiry(row, now, this.deps.audit)

    if (status !== AccessCodeStatus.GENERATED) throw statusError(status)
    // No identity code is sent to a device the store would not admit.
    await admitDevice(device, row.idStore)

    const account = await this.deps.accounts.findById(row.userId)
    const state = await this.deps.security.get(row.userId)

    if (!account) throw INVALID()

    let phone: string | null = null

    if (channel === 'WHATSAPP') {
      const employee = this.deps.whatsapp
        ? await SequelizeEmployeeModel.schema(getTenantName(row.idStore)).findOne({ attributes: ['ePhone'], where: { eId: row.eId }, raw: true }) as { ePhone?: string | null } | null
        : null

      phone = normalizeRecoveryPhone(employee?.ePhone)
      if (!phone) {
        throw new EmployeeError('CHALLENGE_UNAVAILABLE', 'No hay un WhatsApp registrado para ti en este comercio. Ingresa con tu contraseña o pide al administrador que lo actualice.')
      }
    } else if (!this.emailEnabled() || !state.emailVerifiedAt) {
      throw new EmployeeError('CHALLENGE_UNAVAILABLE', 'El envío por correo no está disponible. Ingresa con tu contraseña o con tu sesión.')
    }

    const resend = typeof claim === 'string' && CLAIM_PATTERN.test(claim) && row.claimHash && sameHash(row.claimHash, sha256(claim))

    if (row.claimHash && !resend) {
      throw new EmployeeError('ACCESS_CODE_IN_USE', 'Este código ya se está usando en otro dispositivo.')
    }
    if (!row.claimHash && new Date(row.expiresAt) <= now) throw statusError(AccessCodeStatus.EXPIRED)
    if (resend && row.challengeAttempts >= MAX_CHALLENGE_ATTEMPTS) throw statusError(AccessCodeStatus.REVOKED)

    const nextClaim = resend ? String(claim) : randomBytes(32).toString('base64url')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const challengeExpiresAt = new Date(now.getTime() + CHALLENGE_MINUTES * 60_000)
    const [changed] = await codes().update(
      { claimHash: sha256(nextClaim), challengeHash: otpHash(row.id, code), challengeExpiresAt, challengeChannel: channel },
      {
        where: resend
          ? { id: row.id, status: AccessCodeStatus.GENERATED, claimHash: row.claimHash }
          : { id: row.id, status: AccessCodeStatus.GENERATED, claimHash: null, expiresAt: { [Op.gt]: now } }
      }
    )

    if (changed !== 1) throw new EmployeeError('ACCESS_CODE_IN_USE', 'Este código ya se está usando en otro dispositivo.')

    // Release the claim so the employee can retry (or use another method).
    const release = async (message: string): Promise<never> => {
      if (!resend) await codes().update({ claimHash: null, challengeHash: null, challengeExpiresAt: null, challengeChannel: null }, { where: { id: row.id } })
      throw new EmployeeError('CHALLENGE_UNAVAILABLE', message)
    }
    const name = await storeName(row.idStore)

    if (phone) {
      const outcome = await this.deps.whatsapp!.send(row.idStore, phone, accessCodeText(name, code)).catch(() => 'FAILED' as const)

      if (outcome === 'NO_SENDER') await release(`${name} no tiene su WhatsApp conectado. Ingresa con tu contraseña o pide al administrador que lo conecte.`)
      if (outcome === 'RATE_LIMITED') await release('El WhatsApp del comercio alcanzó su límite de envíos por ahora. Intenta en una hora o pide otro método.')
      if (outcome === 'FAILED') await release('No pudimos enviarte el código por WhatsApp. Inténtalo de nuevo o usa otro método.')
    } else {
      try {
        await this.deps.mailer.send({
          to: account.email,
          subject: 'Tu código de acceso',
          html: challengeEmail(firstName(account.name), code, name)
        })
      } catch {
        await release('No pudimos enviar el código. Usa otro método o inténtalo de nuevo.')
      }
    }

    await this.deps.audit.record({ type: 'EMPLOYEE_QR_CHALLENGE_SENT', userId: row.userId, idStore: row.idStore, ip, metadata: { codeId: row.id, resend: Boolean(resend), channel } })

    return {
      claim: nextClaim,
      destination: phone ? maskPhone(phone) : maskEmail(account.email),
      expiresAt: challengeExpiresAt,
      channel
    }
  }

  async execute (token: unknown, proof: AccessProof, context: { sessionUserId: string | null, ip?: string | null, device?: AccessDevicePort }): Promise<RedeemResult> {
    const row = await this.findByToken(token)

    if (!row) throw INVALID()

    const now = this.now()
    // Where the identity code went (only for the code method). Only EMAIL proves the e-mail.
    const channel: ChallengeChannel | null = proof.method === 'EMAIL_CODE'
      ? (row.challengeChannel === 'EMAIL' ? 'EMAIL' : 'WHATSAPP')
      : null
    const fail = async (reason: string, error: EmployeeError): Promise<never> => {
      await this.deps.audit.record({
        type: 'EMPLOYEE_QR_REDEEM_FAILED',
        userId: row.userId,
        actorId: context.sessionUserId,
        idStore: row.idStore,
        ip: context.ip ?? null,
        metadata: { codeId: row.id, method: proof.method, reason, ...(channel ? { channel } : {}) }
      })
      throw error
    }
    const status = await settleExpiry(row, now, this.deps.audit)

    if (status !== AccessCodeStatus.GENERATED) throw statusError(status)
    // Before the identity proof: an unpaired device spends no attempts and consumes nothing.
    const pairedDeviceId = await admitDevice(context.device, row.idStore)
    const account = await this.deps.accounts.findById(row.userId)

    if (!account) throw INVALID()
    const state = await this.deps.security.get(row.userId)

    /* ---------------- identity proof (QR possession is NOT enough) -------- */

    if (proof.method === 'EMAIL_CODE') {
      const claimOk = typeof proof.claim === 'string' && CLAIM_PATTERN.test(proof.claim) && row.claimHash && sameHash(row.claimHash, sha256(proof.claim))

      if (!claimOk) return await fail('CLAIM', new EmployeeError('ACCESS_CODE_IN_USE', 'Este código se está verificando en otro dispositivo.'))
      if (!row.challengeExpiresAt || new Date(row.challengeExpiresAt) <= now) {
        return await fail('CHALLENGE_EXPIRED', new EmployeeError('ACCESS_CODE_EXPIRED', 'El código de verificación venció. Solicita otro.'))
      }
      if (row.challengeAttempts >= MAX_CHALLENGE_ATTEMPTS) return await fail('ATTEMPTS', statusError(AccessCodeStatus.REVOKED))

      const valid = typeof proof.code === 'string' && OTP_PATTERN.test(proof.code) && row.challengeHash && sameHash(row.challengeHash, otpHash(row.id, proof.code))

      if (!valid) {
        const attempts = row.challengeAttempts + 1

        await codes().update(
          attempts >= MAX_CHALLENGE_ATTEMPTS
            ? { challengeAttempts: attempts, status: AccessCodeStatus.REVOKED, revokedAt: now }
            : { challengeAttempts: attempts },
          { where: { id: row.id, status: AccessCodeStatus.GENERATED } }
        )
        const left = MAX_CHALLENGE_ATTEMPTS - attempts

        return await fail('WRONG_CODE', new EmployeeError(
          'IDENTITY_NOT_VERIFIED',
          left > 0 ? `Código incorrecto. Te quedan ${left} intento${left === 1 ? '' : 's'}.` : 'Demasiados intentos. Pide un QR nuevo.'
        ))
      }
    } else {
      if (new Date(row.expiresAt) <= now) throw statusError(AccessCodeStatus.EXPIRED)

      if (proof.method === 'SESSION') {
        if (!context.sessionUserId || context.sessionUserId !== row.userId) {
          return await fail('IDENTITY_MISMATCH', new EmployeeError('IDENTITY_MISMATCH', 'La sesión activa no corresponde al empleado de este código.'))
        }
      } else if (proof.method === 'PASSWORD') {
        const comparable = Boolean(state.passwordSetAt) &&
          typeof proof.password === 'string' && proof.password.length > 0 && proof.password.length <= 128 &&
          Boolean(account.password)

        if (comparable && this.deps.attempts && !(await this.deps.attempts.reserve(account.email))) {
          return await fail('ATTEMPTS', new EmployeeError('RATE_LIMITED', 'Demasiados intentos con la contraseña de esta cuenta. Espera unos minutos o usa otra forma de confirmar.'))
        }
        const ok = comparable && await this.deps.hasher.compare(proof.password, String(account.password))

        if (ok) await this.deps.attempts?.clear(account.email).catch(() => undefined)
        if (!ok) return await fail('WRONG_PASSWORD', new EmployeeError('IDENTITY_NOT_VERIFIED', 'Contraseña incorrecta.'))
      } else {
        throw INVALID()
      }
    }

    /* ---------------- tenant membership (backend source of truth) -------- */

    const membership = await resolveMembership(row.userId, row.idStore)

    if (!membership || membership.isOwner || membership.eId !== row.eId) {
      await codes().update({ status: AccessCodeStatus.REVOKED, revokedAt: now }, { where: { id: row.id, status: AccessCodeStatus.GENERATED } })

      return await fail('NOT_MEMBER', new EmployeeError('EMPLOYEE_NOT_ACTIVE', 'Tu acceso a este comercio no está activo.'))
    }

    /* ---------------- atomic single use (races / replay) ------------------ */

    const [consumed] = await codes().update(
      { status: AccessCodeStatus.REDEEMED, redeemedAt: now, challengeHash: null },
      { where: { id: row.id, status: AccessCodeStatus.GENERATED } }
    )

    if (consumed !== 1) throw statusError(AccessCodeStatus.REDEEMED)

    const { session, token: accessToken } = await this.deps.createSession.execute({
      user: { id: account.id, email: account.email, name: account.name },
      authVersion: state.authVersion,
      employeeId: row.eId,
      idStore: row.idStore,
      purpose: 'EMPLOYEE_ACCESS',
      method: proof.method,
      sourceId: row.id,
      actorId: row.createdBy,
      ip: context.ip ?? null
    })

    await codes().update({ sessionId: session.id }, { where: { id: row.id } })
    // Revoking the device ends this session. Supplementary: a failure must not undo the access.
    await context.device?.linkTemporarySession(pairedDeviceId, session.id).catch(() => undefined)

    await this.deps.audit.record({
      type: 'EMPLOYEE_QR_REDEEMED',
      userId: row.userId,
      actorId: row.userId,
      idStore: row.idStore,
      ip: context.ip ?? null,
      metadata: { codeId: row.id, method: proof.method, sessionId: session.id, ...(channel ? { channel } : {}) }
    })

    // Only a code delivered by e-mail proves the e-mail: then the first
    // password can be created now. A WhatsApp code proves the number only.
    let passwordSetupToken: string | null = null

    if (channel === 'EMAIL' && !state.passwordSetAt) {
      passwordSetupToken = randomBytes(32).toString('base64url')
      await this.deps.resets.issue({
        userId: account.id,
        tokenHash: hashResetToken(passwordSetupToken),
        expiresAt: new Date(now.getTime() + PASSWORD_SETUP_MINUTES * 60_000),
        requestIp: context.ip ?? null
      })
    }

    const name = await storeName(row.idStore)

    // The notice goes by e-mail; with a WhatsApp code the e-mail is unproven.
    if (channel !== 'WHATSAPP') {
      this.deps.mailer.send({
        to: account.email,
        subject: `Se inició una sesión temporal en ${BRAND_NAME}`,
        html: sessionNoticeEmail(firstName(account.name), name, session.expiresAt)
      }).catch(() => undefined)
    }

    return {
      token: accessToken,
      expiresAt: session.expiresAt,
      idStore: row.idStore,
      storeName: name,
      user: { id: account.id, email: account.email, name: account.name },
      hasPassword: Boolean(state.passwordSetAt),
      passwordSetupToken
    }
  }
}

/* ------------------------------------------------------------------ */
/* Emails (no links: only the code / a notice)                         */
/* ------------------------------------------------------------------ */

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const layout = (body: string): string => `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,sans-serif;color:#282828">
  <table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px"><tr><td>${body}</td></tr></table>
</body></html>`
/** WhatsApp text for the QR identity code (no product name). */
const accessCodeText = (store: string, code: string): string =>
  `Tu código para ingresar a ${store} es *${code}*. Vence en ${CHALLENGE_MINUTES} minutos. ` +
  'Si no estás intentando ingresar, ignora este mensaje y no lo compartas con nadie.'
const challengeEmail = (name: string, code: string, store: string): string => layout(`
  <h1 style="font-size:20px;margin:0 0 16px">Hola ${escapeHtml(name)}</h1>
  <p style="font-size:15px;line-height:1.5;margin:0 0 16px">Tu código para ingresar a <strong>${escapeHtml(store)}</strong> con acceso temporal es:</p>
  <p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:16px 0">${code}</p>
  <p style="font-size:13px;color:#717171;line-height:1.5;margin:0">Vence en ${CHALLENGE_MINUTES} minutos. Si no estás intentando ingresar, ignora este correo y avisa al administrador.</p>`)
const sessionNoticeEmail = (name: string, store: string, expiresAt: Date): string => layout(`
  <h1 style="font-size:20px;margin:0 0 16px">Hola ${escapeHtml(name)}</h1>
  <p style="font-size:15px;line-height:1.5;margin:0">Se inició una sesión temporal con tu cuenta en <strong>${escapeHtml(store)}</strong>. Termina el ${escapeHtml(expiresAt.toLocaleString('es-CO', { timeZone: 'America/Bogota' }))}. Si no fuiste tú, cambia tu contraseña y avisa al administrador.</p>`)
