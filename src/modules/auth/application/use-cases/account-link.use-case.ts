import { Op } from 'sequelize'

import { SequelizeAccountLinkModel } from '../../infrastructure/db/sequelize/models/sequelize-account-link.model'
import type { GoogleIdTokenVerifier } from '../../domain/interfaces/google-id-token-verifier.interface'
import type { AccountRecord, AccountRepository, IdentityRepository } from '../../domain/repositories/account.repository'
import type { UserSecurityRepository } from '../../domain/repositories/user-security.repository'
import type { SecurityAuditPort } from '../../domain/ports/security-audit.port'
import { GOOGLE_PROVIDER } from './google-login.use-case'

/** A person rarely has more than a couple of accounts; caps abuse. */
export const MAX_LINKED_ACCOUNTS = 5

export type AccountLinkErrorCode =
  | 'SAME_ACCOUNT'
  | 'ACCOUNT_NOT_FOUND'
  | 'INVALID_CREDENTIALS'
  | 'LINK_LIMIT'
  | 'NOT_LINKED'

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
}

export interface LinkedAccount {
  userId: string
  name: string
  email: string
  stores: LinkedStore[]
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

  async linkWithGoogle (currentUserId: string, idToken: string, ip?: string | null): Promise<LinkedAccount> {
    const identity = await this.deps.verifier.verify(idToken)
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
      result.push(await this.view(account))
    }
    return result
  }

  /** Returns the other account when the link is still valid. */
  async assertLinked (userId: string, otherId: string): Promise<AccountRecord> {
    if (!otherId || otherId === userId) throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada.', 403)

    const row = await SequelizeAccountLinkModel.schema('public').findOne({ where: pair(userId, otherId) })
    if (!row || !(await this.isValid(row))) {
      await row?.destroy().catch(() => undefined)
      throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada o el vínculo venció. Vuelve a vincularla.', 403)
    }

    const account = await this.deps.accounts.findById(otherId)
    if (!account) throw new AccountLinkError('NOT_LINKED', 'La cuenta no está vinculada.', 403)
    return account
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

    if (existing) {
      // Re-linking renews the proof (e.g. after a password change).
      await existing.update({ authVersionA: versionA, authVersionB: versionB, createdBy: currentUserId })
    } else {
      await model.create({ ...key, authVersionA: versionA, authVersionB: versionB, createdBy: currentUserId })
    }

    await this.deps.audit.record({ type: 'ACCOUNT_LINKED', userId: other.id, actorId: currentUserId, ip, metadata: { method } })
    await this.deps.audit.record({ type: 'ACCOUNT_LINKED', userId: currentUserId, actorId: currentUserId, ip, metadata: { method, other: other.id } })

    // Security notice to the linked account (best effort).
    const current = await this.deps.accounts.findById(currentUserId)
    if (current && this.deps.notify) await this.deps.notify(other, current.email).catch(() => undefined)

    return await this.view(other)
  }

  private async isValid (row: SequelizeAccountLinkModel): Promise<boolean> {
    const [a, b] = await Promise.all([this.deps.security.get(row.userA), this.deps.security.get(row.userB)])
    return a.authVersion === Number(row.authVersionA) && b.authVersion === Number(row.authVersionB)
  }

  private async view (account: AccountRecord): Promise<LinkedAccount> {
    return {
      userId: account.id,
      name: account.name ?? '',
      email: account.email,
      stores: await this.deps.listStores(account.id)
    }
  }
}
