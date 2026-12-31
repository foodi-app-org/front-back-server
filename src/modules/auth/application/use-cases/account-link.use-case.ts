import { Op } from 'sequelize'

import type { GoogleIdentity, GoogleIdTokenVerifier } from '../../domain/interfaces/google-id-token-verifier.interface'
import type { SecurityAuditPort } from '../../domain/ports/security-audit.port'
import type {
 AccountRecord, AccountRepository, IdentityRepository
} from '../../domain/repositories/account.repository'
import type { UserSecurityRepository } from '../../domain/repositories/user-security.repository'
import { SequelizeAccountLinkModel } from '../../infrastructure/db/sequelize/models/sequelize-account-link.model'
import { GOOGLE_PROVIDER } from './google-login.use-case'

/** A person rarely has more than a couple of accounts; caps abuse. */
export const MAX_LINKED_ACCOUNTS = 5

/**
 * Switching into an account requires a fresh proof of THAT account (its own
 * login, the link itself or a step-up) within this window. A stolen session
 * of one account therefore cannot silently pivot into the linked one.
 * ACCOUNT_SWITCH_STEP_UP_SECONDS (60..86400), default 15 min.
 */
export const stepUpWindowSeconds = (env: NodeJS.ProcessEnv = process.env): number => {
  const value = Number(env.ACCOUNT_SWITCH_STEP_UP_SECONDS)

  return Number.isFinite(value) && value >= 60 && value <= 86_400 ? Math.floor(value) : 15 * 60
}

/**
 * A link is not forever: after this many days it expires and must be
 * re-linked (proving the other account again). Re-linking renews it.
 * ACCOUNT_LINK_MAX_AGE_DAYS (1..365), default 90.
 */
export const linkMaxAgeDays = (env: NodeJS.ProcessEnv = process.env): number => {
  const value = Number(env.ACCOUNT_LINK_MAX_AGE_DAYS)

  return Number.isFinite(value) && value >= 1 && value <= 365 ? Math.floor(value) : 90
}

/** At most one "someone entered your account" e-mail per account every 12 h. */
export const SWITCH_NOTICE_INTERVAL_MS = 12 * 60 * 60 * 1000

/** Fresh proof of the target account for a step-up. */
export interface SwitchProof {
  idToken?: string | null
  password?: string | null
  /** Identity already verified by the signed central OIDC broker. */
  identity?: GoogleIdentity | null
}

export type AccountLinkErrorCode =
  | 'SAME_ACCOUNT'
  | 'ACCOUNT_NOT_FOUND'
  | 'INVALID_CREDENTIALS'
  | 'LINK_LIMIT'
  | 'NOT_LINKED'
  | 'STEP_UP_REQUIRED'

export class AccountLinkError extends Error {
  constructor (readonly code: AccountLinkErrorCode, message: string, readonly status = 400) {
    super(message)
    this.name = 'AccountLinkError'
  }
}

export interface LinkedStore {
  idStore: string
  storeName: string
  isOwner: boolean
  roleName?: string | null
}

export interface LinkedAccount {
  userId: string
  name: string
  email: string
  stores: LinkedStore[]
  /** When the link was created or renewed (ISO). */
  linkedAt: string | null
  /** When the link expires and must be renewed (ISO). */
  expiresAt: string | null
}

interface Deps {
  accounts: AccountRepository
  identities: IdentityRepository
  security: UserSecurityRepository
  verifier: GoogleIdTokenVerifier
  /** Password proof of the other account (same rules/lockouts as login). */
  verifyPassword: (email: string, password: string) => Promise<{ id?: unknown }>
  listStores: (userId: string) => Promise<LinkedStore[]>
  audit: SecurityAuditPort
  /** Optional security notice to the linked account. */
  notify?: (account: AccountRecord, linkedEmail: string) => Promise<void>
  /** Security notice: someone entered `account` from the linked `fromEmail`. */
  notifySwitch?: (account: AccountRecord, fromEmail: string, at: Date) => Promise<void>
  now?: () => Date
}

const pair = (a: string, b: string): { userA: string, userB: string } => a < b ? { userA: a, userB: b } : { userA: b, userB: a }

/**
 * Links accounts that belong to the same person so the store switcher can
 * move between their stores.
 *
 * Security model:
 *  - Linking requires a FRESH proof of the other account (Google ID token or
 *    its password), never just knowing its email.
 *  - The link records both auth versions; changing the password or logging
 *    out everywhere on either account invalidates it.
 *  - Switching issues a session of the other account only while the link is
 *    valid; permissions are always those of the account in use.
 *  - Temporary (QR) sessions cannot link or switch (enforced by the caller).
 */
export class AccountLinkService {
  constructor (private readonly deps: Deps) {}

  private now (): Date {
    return this.deps.now?.() ?? new Date()
  }

  /**
   * Records a fresh authentication of `userId` (password/Google login) on all
   * its links, so switching into it right after signing in needs no step-up.
   */
  async recordAuthentication (userId: string): Promise<void> {
    if (!userId) return
    const model = SequelizeAccountLinkModel.schema('public')
    const at = this.now()

    await model.update({ proofAtA: at }, { where: { userA: userId } }).catch(() => undefined)
    await model.update({ proofAtB: at }, { where: { userB: userId } }).catch(() => undefined)
  }

  async linkWithGoogle (currentUserId: string, idToken: string, ip?: string | null): Promise<LinkedAccount> {
    const identity = await this.deps.verifier.verify(idToken)

    return await this.linkWithVerifiedIdentity(currentUserId, identity, ip)
  }

  async linkWithVerifiedIdentity (currentUserId: string, identity: GoogleIdentity, ip?: string | null): Promise<LinkedAccount> {
    if (!identity.emailVerified || !identity.subject || !identity.email.trim()) {
      throw new AccountLinkError('INVALID_CREDENTIALS', 'La identidad de Google no es válida.', 401)
    }
    const known = await this.deps.identities.findBySubject(GOOGLE_PROVIDER, identity.subject)
    // Google proves control of the (verified) email even if the account never
    // used Google before. Never creates accounts here.
    const account = known
      ? await this.deps.accounts.findById(known.userId)
      : await this.deps.accounts.findByEmail(identity.email)

    if (!account) {
      throw new AccountLinkError('ACCOUNT_NOT_FOUND', 'No hay una cuenta registrada con ese Google. Inicia sesión con ella al menos una vez.')
    }

    return await this.link(currentUserId, account, 'google', ip)
  }

  async linkWithPassword (currentUserId: string, email: string, password: string, ip?: string | null): Promise<LinkedAccount> {
    let proven: { id?: unknown }

    try {
      proven = await this.deps.verifyPassword(email.trim().toLowerCase(), password)
    } catch {
      throw new AccountLinkError('INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.', 401)
    }
    const account = proven?.id ? await this.deps.accounts.findById(String(proven.id)) : null

    if (!account) throw new AccountLinkError('INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.', 401)

    return await this.link(currentUserId, account, 'password', ip)
  }

  async list (userId: string): Promise<LinkedAccount[]> {
    const rows = await SequelizeAccountLinkModel.schema('public').findAll({
      where: { [Op.or]: [{ userA: userId }, { userB: userId }] },
      order: [['createdAt', 'ASC']]
    })
    const result: LinkedAccount[] = []

    for (const row of rows) {
      const otherId = row.userA === userId ? row.userB : row.userA

      if (!(await this.isValid(row))) {
        await row.destroy().catch(() => undefined)
        continue
      }
      const account = await this.deps.accounts.findById(otherId)

      if (!account) continue
      result.push(await this.view(account, row))
    }

    return result
  }

  /**
   * Returns the other account when the link is still valid AND that account
   * was proven recently. Otherwise, a `proof` of the other account (Google ID
   * token or its password) is required: STEP_UP_REQUIRED.
   */
  async assertLinked (userId: string, otherId: string, proof: SwitchProof = {}): Promise<AccountRecord> {
    if (!otherId || otherId === userId) throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada.', 403)

    const row = await SequelizeAccountLinkModel.schema('public').findOne({ where: pair(userId, otherId) })

    if (!row || !(await this.isValid(row))) {
      await row?.destroy().catch(() => undefined)
      throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada o el vínculo venció. Vuelve a vincularla.', 403)
    }

    const account = await this.deps.accounts.findById(otherId)

    if (!account) throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada.', 403)

    const proofKey = row.userA === otherId ? 'proofAtA' : 'proofAtB'
    const provenAt = row[proofKey] ? new Date(row[proofKey] as Date).getTime() : 0
    const fresh = this.now().getTime() - provenAt <= stepUpWindowSeconds() * 1000

    if (!fresh) {
      if (!proof.idToken && !proof.password && !proof.identity) {
        throw new AccountLinkError('STEP_UP_REQUIRED', `Confirma que eres el dueño de ${account.email} para continuar.`, 403)
      }
      await this.verifyProof(account, proof)
      await row.update({ [proofKey]: this.now() })
    }

    // Proof verification may involve an external Google verifier or password
    // check. Re-read the relationship afterwards so an unlink or auth-version
    // change that happened during that work cannot authorize this switch.
    const currentLink = await SequelizeAccountLinkModel.schema('public').findOne({ where: pair(userId, otherId) })

    if (!currentLink || !(await this.isValid(currentLink))) {
      await currentLink?.destroy().catch(() => undefined)
      throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada o el vínculo venció. Vuelve a vincularla.', 403)
    }

    return account
  }

  /**
   * Verifies a fresh proof (Google ID token or password) that belongs to
   * `account` itself, never to another one. Also used to re-authenticate
   * sensitive actions (e.g. transferring a store).
   */
  async proveAccount (account: AccountRecord, proof: SwitchProof): Promise<void> {
    return await this.verifyProof(account, proof)
  }

  /** The proof must belong to `account` itself, never to another one. */
  private async verifyProof (account: AccountRecord, proof: SwitchProof): Promise<void> {
    if (proof.identity) {
      const identity = proof.identity

      if (!identity.emailVerified || !identity.subject) {
        throw new AccountLinkError('INVALID_CREDENTIALS', `Inicia sesión con Google usando ${account.email}.`, 401)
      }
      const known = await this.deps.identities.findBySubject(GOOGLE_PROVIDER, identity.subject)

      if (known && known.userId !== account.id) {
        throw new AccountLinkError('INVALID_CREDENTIALS', `Inicia sesión con Google usando ${account.email}.`, 401)
      }
      if (!known) {
        if (identity.email.trim().toLowerCase() !== account.email.trim().toLowerCase()) {
          throw new AccountLinkError('INVALID_CREDENTIALS', `Inicia sesión con Google usando ${account.email}.`, 401)
        }
        const linked = await this.deps.identities.link({
          userId: account.id, provider: GOOGLE_PROVIDER, subject: identity.subject, email: identity.email
        })

        if (linked.userId !== account.id) {
          throw new AccountLinkError('INVALID_CREDENTIALS', `Inicia sesión con Google usando ${account.email}.`, 401)
        }
      }

      return
    }

    if (proof.idToken) {
      const identity = await this.deps.verifier.verify(proof.idToken)
      const known = await this.deps.identities.findBySubject(GOOGLE_PROVIDER, identity.subject)
      const owner = known ? known.userId : (await this.deps.accounts.findByEmail(identity.email))?.id

      if (owner !== account.id) {
        throw new AccountLinkError('INVALID_CREDENTIALS', `Inicia sesión con Google usando ${account.email}.`, 401)
      }

      return
    }

    try {
      const proven = await this.deps.verifyPassword(account.email.trim().toLowerCase(), String(proof.password ?? ''))

      if (String(proven?.id ?? '') !== account.id) throw new Error('mismatch')
    } catch {
      throw new AccountLinkError('INVALID_CREDENTIALS', 'Contraseña incorrecta.', 401)
    }
  }

  async unlink (userId: string, otherId: string, ip?: string | null): Promise<boolean> {
    if (!otherId || otherId === userId) return false
    const removed = await SequelizeAccountLinkModel.schema('public').destroy({ where: pair(userId, otherId) })

    if (removed > 0) {
      await this.deps.audit.record({ type: 'ACCOUNT_UNLINKED', userId, actorId: userId, ip, metadata: { other: otherId } })
    }

    return removed > 0
  }

  private async link (currentUserId: string, other: AccountRecord, method: 'google' | 'password', ip?: string | null): Promise<LinkedAccount> {
    if (other.id === currentUserId) {
      throw new AccountLinkError('SAME_ACCOUNT', 'Esa es la cuenta con la que ya iniciaste sesión.')
    }

    const model = SequelizeAccountLinkModel.schema('public')
    const key = pair(currentUserId, other.id)
    const existing = await model.findOne({ where: key })

    if (!existing) {
      const count = await model.count({ where: { [Op.or]: [{ userA: currentUserId }, { userB: currentUserId }] } })

      if (count >= MAX_LINKED_ACCOUNTS) {
        throw new AccountLinkError('LINK_LIMIT', `Puedes vincular hasta ${MAX_LINKED_ACCOUNTS} cuentas.`)
      }
    }

    const versionA = (await this.deps.security.get(key.userA)).authVersion
    const versionB = (await this.deps.security.get(key.userB)).authVersion
    // The other account was just proven: switching into it needs no step-up
    // for a while. The current one only has a session, not a fresh proof.
    const proofKey = key.userA === other.id ? 'proofAtA' : 'proofAtB'
    // Linking (or re-linking) also restarts the link's lifetime.
    const fields = { authVersionA: versionA, authVersionB: versionB, createdBy: currentUserId, linkedAt: this.now(), [proofKey]: this.now() }
    const saved = existing
      ? await existing.update(fields)
      : await model.create({ ...key, ...fields })

    await this.deps.audit.record({ type: 'ACCOUNT_LINKED', userId: other.id, actorId: currentUserId, ip, metadata: { method } })
    await this.deps.audit.record({ type: 'ACCOUNT_LINKED', userId: currentUserId, actorId: currentUserId, ip, metadata: { method, other: other.id } })

    // Security notice to the linked account (best effort).
    const current = await this.deps.accounts.findById(currentUserId)

    if (current && this.deps.notify) await this.deps.notify(other, current.email).catch(() => undefined)

    return await this.view(other, saved)
  }

  /**
   * Called after a successful switch into `target`: e-mails the target
   * account ("someone entered your account from <linked e-mail>"), at most
   * once every 12 h per account so frequent switching does not spam.
   */
  async noticeSwitch (fromUserId: string, target: AccountRecord): Promise<void> {
    if (!this.deps.notifySwitch) return
    const row = await SequelizeAccountLinkModel.schema('public').findOne({ where: pair(fromUserId, target.id) })

    if (!row) return

    const noticeKey = row.userA === target.id ? 'noticeAtA' : 'noticeAtB'
    const last = row[noticeKey] ? new Date(row[noticeKey] as Date).getTime() : 0
    const now = this.now()

    if (now.getTime() - last < SWITCH_NOTICE_INTERVAL_MS) return

    const from = await this.deps.accounts.findById(fromUserId)

    await row.update({ [noticeKey]: now })
    await this.deps.notifySwitch(target, from?.email ?? 'otra cuenta vinculada', now).catch(() => undefined)
  }

  /** When the link stops being valid (linkedAt + max age). */
  private expiresAt (row: SequelizeAccountLinkModel): Date {
    const since = new Date((row.linkedAt ?? row.createdAt) as Date).getTime()

    return new Date(since + linkMaxAgeDays() * 24 * 60 * 60 * 1000)
  }

  /**
   * A link is valid while (1) neither account changed its password or logged
   * out everywhere since linking and (2) it has not expired.
   */
  private async isValid (row: SequelizeAccountLinkModel): Promise<boolean> {
    if (this.now().getTime() > this.expiresAt(row).getTime()) return false
    const [a, b] = await Promise.all([this.deps.security.get(row.userA), this.deps.security.get(row.userB)])

    return a.authVersion === Number(row.authVersionA) && b.authVersion === Number(row.authVersionB)
  }

  private async view (account: AccountRecord, row: SequelizeAccountLinkModel): Promise<LinkedAccount> {
    const linkedAt = row.linkedAt ?? row.createdAt

    return {
      userId: account.id,
      name: account.name ?? '',
      email: account.email,
      stores: await this.deps.listStores(account.id),
      linkedAt: linkedAt ? new Date(linkedAt).toISOString() : null,
      expiresAt: this.expiresAt(row).toISOString()
    }
  }
}
