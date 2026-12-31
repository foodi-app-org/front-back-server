import { Op } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { assertFeatureAvailable } from '../../../shared/infrastructure/authorization/feature-gates'
import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import type { SecurityAuditPort } from '../../auth/domain/ports/security-audit.port'
import type { UserSecurityRepository } from '../../auth/domain/repositories/user-security.repository'
import { EmployeeError } from '../domain/errors/employee.error'
import { parseInvitationToken } from '../domain/invitation-token'
import {
  EmployeeStatus,
  InvitationChannel,
  InvitationStatus,
  SequelizeEmployeeInvitationModel,
  SequelizeEmployeeModel
} from '../infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizePendingInvitationModel } from '../infrastructure/db/sequelize/models/sequelize-pending-invitation.model'
import { SequelizeStoreMembershipModel } from '../infrastructure/db/sequelize/models/sequelize-store-membership.model'
import { unindexPendingInvitation } from './pending-invitation-index'

const INVITEE_PAUSED_MESSAGE = 'El comercio no puede sumar personas a su equipo en este momento. Tu invitación sigue vigente: inténtalo más tarde o contacta al comercio.'

export interface PasswordHasher {
  hash (value: string): Promise<string>
  compare (value: string, hash: string): Promise<boolean>
}

/** Password attempts of an account, shared with the login. */
export interface PasswordAttempts {
  /** Spends one attempt; false when none are left. */
  reserve (email: string): Promise<boolean>
  clear (email: string): Promise<void>
}

interface UserRow { id: string, name: string, email: string, password: string }

const ACCEPTABLE = [InvitationStatus.PENDING, InvitationStatus.SENT, InvitationStatus.FAILED]
const MIN_PASSWORD = 8
const invalid = (): never => {
  throw new EmployeeError('INVITATION_INVALID', 'La invitación no es válida.')
}

export class InvitationAcceptanceService {
  constructor (
    private readonly hasher: PasswordHasher,
    private readonly now: () => Date = () => new Date(),
    /** Global credential state (optional for legacy callers/tests). */
    private readonly security?: UserSecurityRepository,
    /** Audit trail (optional for legacy callers/tests). */
    private readonly audit?: SecurityAuditPort,
    /** Without it (tests) the password is compared without a limit. */
    private readonly attempts?: PasswordAttempts
  ) {}

  /**
   * Only passwords the user chose prove ownership (not legacy Google hashes).
   * The inviter also holds the link, so each guess spends a login attempt of the account.
   */
  private async passwordMatches (account: UserRow, password: string): Promise<boolean> {
    if (!password || !account.password) return false
    if (this.security && !(await this.security.get(account.id)).passwordSetAt) return false
    if (this.attempts && !(await this.attempts.reserve(account.email))) {
      throw new EmployeeError('RATE_LIMITED', 'Demasiados intentos con la contraseña de esta cuenta. Espera unos minutos o acepta la invitación desde tu sesión.')
    }
    const matches = await this.hasher.compare(password, account.password)

    if (matches) await this.attempts?.clear(account.email).catch(() => undefined)

    return matches
  }

  private async load (token: unknown) {
    const parsed = parseInvitationToken(token)

    if (!parsed) return invalid()

    const store = await models.Store.schema('public').findOne({
      attributes: ['idStore', 'storeName'], where: { idStore: parsed.idStore }, raw: true
    }) as { idStore: string, storeName: string } | null

    if (!store) return invalid()

    const tenant = getTenantName(store.idStore)
    const invitation = await SequelizeEmployeeInvitationModel.schema(tenant).findOne({
      where: { tokenHash: parsed.tokenHash, idStore: store.idStore }
    }).catch(() => null)

    if (!invitation) return invalid()

    const employee = await SequelizeEmployeeModel.schema(tenant).findOne({
      where: { eId: invitation.eId, idStore: store.idStore }
    })

    if (!employee) return invalid()

    const role = employee.idRole
      ? await models.Role.schema(tenant).findOne({ where: { idRole: employee.idRole }, raw: true }) as { name: string, state: number } | null
      : null

    return { store, tenant, invitation, employee, role }
  }

  /** Resolves the identity context from the signed invitation token itself. */
  async googleIdentityContext (token: unknown): Promise<{
    storeId: string
    invitationRef: string
    expectedEmail: string
  }> {
    const { store, invitation, employee } = await this.load(token)

    this.assertUsable(invitation, employee)
    const expectedEmail = (employee.eEmail ?? '').trim().toLowerCase()

    if (!expectedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail)) return invalid()

    return { storeId: store.idStore, invitationRef: employee.eId, expectedEmail }
  }

  private assertUsable (invitation: SequelizeEmployeeInvitationModel, employee: SequelizeEmployeeModel): void {
    if (invitation.status === InvitationStatus.ACCEPTED) {
      throw new EmployeeError('INVITATION_ALREADY_USED', 'Esta invitación ya fue utilizada. Inicia sesión.')
    }
    if (!ACCEPTABLE.includes(invitation.status) || employee.status !== EmployeeStatus.INVITED || Number(employee.eState) !== 1) {
      return invalid()
    }
    if (invitation.expiresAt.getTime() <= this.now().getTime()) {
      throw new EmployeeError('INVITATION_EXPIRED', 'La invitación venció. Pide al comercio que te envíe una nueva.')
    }
  }

  private async findUser (email: string): Promise<UserRow | null> {
    return await models.User.schema('public').findOne({ where: { email }, raw: true }) as UserRow | null
  }

  async preview (token: unknown, sessionUserId?: string | null) {
    const { store, invitation, employee, role } = await this.load(token)
    const email = (employee.eEmail ?? '').toLowerCase()
    let status: string = invitation.status

    try {
      this.assertUsable(invitation, employee)
    } catch (error) {
      status = (error as EmployeeError).extensions?.code === 'INVITATION_EXPIRED' ? InvitationStatus.EXPIRED : status
      if (status !== InvitationStatus.EXPIRED && status !== InvitationStatus.ACCEPTED) status = 'INVALID'
    }

    const account = email ? await this.findUser(email) : null

    return {
      storeName: store.storeName,
      roleName: role?.name ?? '',
      employeeName: employee.name ?? '',
      // Masked: the token holder already knows it, but the page may be shared.
      email: email.replace(/^(.{2}).*(@.*)$/, '$1•••$2'),
      expiresAt: invitation.expiresAt,
      status,
      accountExists: Boolean(account),
      // The signed-in user is the invited account: accept without a password.
      sessionMatches: Boolean(account && sessionUserId && account.id === sessionUserId)
    }
  }

  /**
   * Accepts the invitation:
   *  - new account: creates the user with the chosen password;
   *  - existing account: proven by the active session of that same account
   *    (e.g. Google login) or by its password.
   * The employee becomes ACTIVE and the token is consumed.
   */
  async accept (
    token: unknown,
    input: { password?: string | null, name?: string | null },
    sessionUserId?: string | null
  ) {
    const { store, tenant, invitation, employee } = await this.load(token)
    const email = (employee.eEmail ?? '').toLowerCase()
    const password = typeof input.password === 'string' ? input.password : ''
    // Idempotent retry: the same account that already accepted gets success
    // (e.g. the first response was lost) instead of "already used".
    // Also resumes an acceptance cut short after the employee was claimed (token still live): see `resume`.
    const retriable = invitation.status === InvitationStatus.ACCEPTED || ACCEPTABLE.includes(invitation.status)

    if (retriable && employee.status === EmployeeStatus.ACTIVE && employee.idUser) {
      const owner = await this.findUser(email)
      const sameAccount = Boolean(owner && owner.id === employee.idUser && (
        owner.id === sessionUserId ||
        await this.passwordMatches(owner, password)
      ))

      if (sameAccount && owner && await this.resume({ store, tenant, invitation, employee, user: owner, method: 'link' })) {
        return { success: true, email, idStore: store.idStore, storeName: store.storeName }
      }
    }

    this.assertUsable(invitation, employee)
    // Commercial eligibility of the inviting store (Rewards). The pending invitation is kept, never deleted.
    await assertFeatureAvailable(store.idStore, 'employees.invite', INVITEE_PAUSED_MESSAGE)

    let user = await this.findUser(email)
    const now = this.now()
    const provenBySession = Boolean(user && sessionUserId && user.id === sessionUserId)

    if (!provenBySession && (password.length < MIN_PASSWORD || password.length > 128)) {
      throw new EmployeeError('BAD_USER_INPUT', `La contraseña debe tener entre ${MIN_PASSWORD} y 128 caracteres.`)
    }

    if (user && !provenBySession) {
      if (!(await this.passwordMatches(user, password))) {
        throw new EmployeeError('ACCOUNT_EXISTS_WRONG_PASSWORD', 'La contraseña no coincide. Inicia sesión con tu cuenta para aceptar la invitación.')
      }
    } else if (!user) {
      const name = (input.name ?? employee.name ?? '').trim().slice(0, 120) || email
      const hashed = await this.hasher.hash(password)
      const id = uuidv4()

      await models.User.schema('public').create({ id, name, email, password: hashed, createdAt: now, updatedAt: now })
      user = { id, name, email, password: hashed }

      // The password was chosen by the invitee. The email is proven only when
      // the link travelled by email (WhatsApp proves the phone, not the email).
      await this.security?.markPasswordSet(id, now)
      if (invitation.channel === InvitationChannel.EMAIL) await this.security?.markEmailVerified(id, now)
    }

    await this.activate({ store, tenant, invitation, employee, user, now, method: 'link' })

    return { success: true, email, idStore: store.idStore, storeName: store.storeName }
  }

  /**
   * Invitations addressed to the signed-in account, found without the link
   * (e.g. /merchant lets the person join a store instead of creating one).
   *
   * Only for accounts whose email is verified: otherwise anyone could sign
   * up with someone else's email and pick up their invitations. Every entry is
   * re-validated in the tenant; stale index rows are skipped.
   */
  async listForAccount (userId?: string | null, page = 0, max = 20) {
    const account = await this.verifiedAccount(userId)

    if (!account) return { items: [], nextPage: null as number | null }

    const safePage = Number.isInteger(page) && page >= 0 ? Math.min(500, page) : 0
    const safeMax = Number.isInteger(max) ? Math.min(100, Math.max(1, max)) : 20
    const now = this.now()
    const pendingIndex = SequelizePendingInvitationModel.schema('public')

    await pendingIndex.destroy({
      where: { email: account.email.toLowerCase(), expiresAt: { [Op.lte]: now } }
    }).catch(() => undefined)

    const rows = await pendingIndex.findAll({
      where: { email: account.email.toLowerCase(), expiresAt: { [Op.gt]: now } },
      order: [['createdAt', 'DESC'], ['idStore', 'ASC'], ['eId', 'ASC']],
      limit: safeMax + 1,
      offset: safePage * safeMax
    }).catch(() => [])
    const hasMore = rows.length > safeMax
    const result: Array<{
      idStore: string
      eId: string
      storeName: string
      roleName: string
      employeeName: string
      expiresAt: Date
    }> = []

    for (const row of rows.slice(0, safeMax)) {
      const loaded = await this.loadForAccount(account, row.idStore, row.eId).catch(() => null)

      if (!loaded) continue
      const { store, invitation, employee, role } = loaded

      result.push({
        idStore: store.idStore,
        eId: employee.eId,
        storeName: store.storeName,
        roleName: role?.name ?? '',
        employeeName: employee.name ?? '',
        expiresAt: invitation.expiresAt
      })
    }

    return { items: result, nextPage: hasMore && safePage < 500 ? safePage + 1 : null }
  }

  /**
   * Accepts an invitation addressed to the signed-in, email-verified account.
   * The session proves the account; the verified email proves the invitee.
   */
  async acceptForAccount (userId: string | null | undefined, idStore: unknown, eId: unknown) {
    const account = await this.verifiedAccount(userId)

    if (!account) {
      throw new EmployeeError('EMAIL_NOT_VERIFIED', 'Verifica tu correo o abre el enlace de la invitación para aceptarla.')
    }
    if (typeof idStore !== 'string' || typeof eId !== 'string' || !idStore || !eId) return invalid()

    const loaded = await this.loadForAccount(account, idStore, eId, true)

    if (!loaded) return invalid()

    const { store, tenant, invitation, employee } = loaded

    // An acceptance of this same account cut short after the claim (token still live) is completed, not rejected.
    if (
      employee.status === EmployeeStatus.ACTIVE && employee.idUser === account.id && ACCEPTABLE.includes(invitation.status) &&
      await this.resume({ store, tenant, invitation, employee, user: account, method: 'session' })
    ) {
      return { success: true, email: account.email, idStore: store.idStore, storeName: store.storeName }
    }
    this.assertUsable(invitation, employee)
    // Commercial eligibility of the inviting store (Rewards). The pending invitation is kept, never deleted.
    await assertFeatureAvailable(store.idStore, 'employees.invite', INVITEE_PAUSED_MESSAGE)

    await this.activate({ store, tenant, invitation, employee, user: account, now: this.now(), method: 'session' })

    return { success: true, email: account.email, idStore: store.idStore, storeName: store.storeName }
  }

  private async verifiedAccount (userId?: string | null): Promise<UserRow | null> {
    if (!userId) return null
    const account = await models.User.schema('public').findOne({ where: { id: userId }, raw: true }) as UserRow | null

    if (!account?.email) return null
    // Without the security repository the email cannot be proven: deny.
    if (!this.security || !(await this.security.get(account.id)).emailVerifiedAt) return null

    return account
  }

  /**
   * Loads the newest usable invitation of an employee addressed to `account`.
   * Returns null (or, with `strict`, the last invitation so assertUsable can
   * report EXPIRED/ALREADY_USED) when it is not for this account.
   */
  private async loadForAccount (account: UserRow, idStore: string, eId: string, strict = false) {
    const store = await models.Store.schema('public').findOne({
      attributes: ['idStore', 'storeName', 'id'], where: { idStore }, raw: true
    }) as { idStore: string, storeName: string, id: string } | null

    if (!store) return null
    // Owners already have full access to their own store.
    if (store.id === account.id) return null

    const tenant = getTenantName(store.idStore)
    const employee = await SequelizeEmployeeModel.schema(tenant).findOne({ where: { eId, idStore: store.idStore } })

    if (!employee || (employee.eEmail ?? '').trim().toLowerCase() !== account.email.trim().toLowerCase()) return null

    const invitation = await SequelizeEmployeeInvitationModel.schema(tenant).findOne({
      where: { eId: employee.eId, idStore: store.idStore },
      // Same tie-break as the sends (FV-07): on equal `createdAt` the greater `idInvitation` is the newest.
      order: [['createdAt', 'DESC'], ['idInvitation', 'DESC']]
    })

    if (!invitation) return null

    if (!strict) {
      try {
        this.assertUsable(invitation, employee)
      } catch {
        return null
      }
    }

    const role = employee.idRole
      ? await models.Role.schema(tenant).findOne({ where: { idRole: employee.idRole }, raw: true }) as { name: string } | null
      : null

    return { store, tenant, invitation, employee, role }
  }

  /**
   * Shared activation: claims the employee (INVITED → ACTIVE) and then consumes the token once. If the token
   * cannot be consumed (dead link or failed write) the claim is released.
   */
  private async activate (input: {
    store: { idStore: string }
    tenant: string
    invitation: SequelizeEmployeeInvitationModel
    employee: SequelizeEmployeeModel
    user: UserRow
    now: Date
    /** link: from the invitation link; session: from /merchant without the link. */
    method: 'link' | 'session'
  }): Promise<void> {
    const { store, tenant, invitation, employee, user, now } = input
    // Tenant copy used by tenant-scoped user queries (getUser).
    const tenantUsers = models.User.schema(tenant)
    const tenantUser = await tenantUsers.findOne({ where: { id: user.id } }).catch(() => null)

    if (!tenantUser) {
      await tenantUsers.create({ id: user.id, name: user.name, email: user.email, password: user.password, createdAt: now, updatedAt: now })
        .catch(() => undefined)
    }

    // FV-06: both writes are compare-and-set, employee first, token second. Claiming the employee
    // (INVITED → ACTIVE) is what a concurrent `revokeInvitation` competes for: whoever loses that write fails, so
    // the store never gets "revoked" for someone who ends up active, nor the invitee "accepted" for an access that
    // was revoked. A concurrent accept of the same token loses here too. `remove` and `setStatus` do not take part
    // in this exclusion.
    const employees = SequelizeEmployeeModel.schema(tenant)
    const [activated] = await employees.update(
      { idUser: user.id, status: EmployeeStatus.ACTIVE, acceptedAt: now },
      { where: { eId: employee.eId, idStore: store.idStore, status: EmployeeStatus.INVITED, eState: 1 } }
    )

    if (activated !== 1) {
      throw new EmployeeError('INVITATION_ALREADY_USED', 'Esta invitación ya fue utilizada. Inicia sesión.')
    }
    // Undoes only the claim above (same user, same instant), never a later activation.
    const releaseClaim = async (): Promise<void> => {
      await employees.update(
        { idUser: employee.idUser, status: EmployeeStatus.INVITED, acceptedAt: employee.acceptedAt },
        { where: { eId: employee.eId, idStore: store.idStore, status: EmployeeStatus.ACTIVE, idUser: user.id, acceptedAt: now } }
      )
    }
    // Then the token, once. If it was revoked or replaced after `assertUsable` (revocation followed by a new
    // invitation, or a resend), this link is dead: the employee goes back to INVITED for the link that is valid.
    // A write that throws (busy database, dropped connection) releases the claim too: an active employee always
    // has a consumed token.
    let consumed = 0

    try {
      [consumed] = await SequelizeEmployeeInvitationModel.schema(tenant).update(
        { status: InvitationStatus.ACCEPTED, acceptedAt: now },
        { where: { idInvitation: invitation.idInvitation, status: ACCEPTABLE } }
      )
    } catch (error) {
      await releaseClaim().catch(() => undefined)
      throw error
    }
    if (consumed !== 1) {
      // A retry of this same account (`resume`) may have completed the acceptance on top of this claim: it stamps
      // the token it consumes with the claim's `acceptedAt`. Then the employee stays active and this request
      // succeeds too; releasing here would leave an accepted token with nobody active. Tokens accepted in other
      // cycles carry another instant and do not count.
      const resumed = await SequelizeEmployeeInvitationModel.schema(tenant).count({
        where: { eId: employee.eId, idStore: store.idStore, status: InvitationStatus.ACCEPTED, acceptedAt: now }
      })

      if (resumed === 0) {
        await releaseClaim()

        return invalid()
      }
    }
    await employee.reload()

    await this.syncIndex(user.id, store.idStore, employee.eId)

    await unindexPendingInvitation(store.idStore, employee.eId)

    // Already recorded by the retry that consumed the token.
    if (consumed !== 1) return

    await this.audit?.record({
      type: 'EMPLOYEE_INVITATION_ACCEPTED',
      userId: user.id,
      actorId: user.id,
      idStore: store.idStore,
      metadata: { eId: employee.eId, employeeName: employee.name ?? user.name ?? null, employeeEmail: user.email, channel: invitation.channel, method: input.method }
    }).catch(() => undefined)
  }

  /**
   * Idempotent retry by the account that already holds the employee (ACTIVE, `idUser` proven by the caller).
   * If `activate` was cut short after the claim (the token write threw and the claim could not be released), the
   * token is still live: it is consumed here with the same conditional write, and the indexes and the audit record
   * are completed. Returns false when the token is neither accepted nor consumable (revoked or replaced).
   */
  private async resume (input: {
    store: { idStore: string }
    tenant: string
    invitation: SequelizeEmployeeInvitationModel
    employee: SequelizeEmployeeModel
    user: UserRow
    method: 'link' | 'session'
  }): Promise<boolean> {
    const { store, tenant, invitation, employee, user } = input

    if (invitation.status !== InvitationStatus.ACCEPTED) {
      const [consumed] = await SequelizeEmployeeInvitationModel.schema(tenant).update(
        { status: InvitationStatus.ACCEPTED, acceptedAt: employee.acceptedAt ?? this.now() },
        { where: { idInvitation: invitation.idInvitation, status: ACCEPTABLE } }
      )

      if (consumed !== 1) {
        const settled: InvitationStatus = (await invitation.reload()).status

        if (settled !== InvitationStatus.ACCEPTED) return false
      } else {
        await this.audit?.record({
          type: 'EMPLOYEE_INVITATION_ACCEPTED',
          userId: user.id,
          actorId: user.id,
          idStore: store.idStore,
          metadata: { eId: employee.eId, employeeName: employee.name ?? user.name ?? null, employeeEmail: user.email, channel: invitation.channel, method: input.method }
        }).catch(() => undefined)
      }
    }

    await this.syncIndex(user.id, store.idStore, employee.eId)
    await unindexPendingInvitation(store.idStore, employee.eId)

    return true
  }

  /**
   * The public index only speeds up "my stores"; authorization reads the
   * tenant. A failure here must not undo an accepted invitation.
   */
  private async syncIndex (userId: string, idStore: string, eId: string): Promise<void> {
    try {
      const index = SequelizeStoreMembershipModel.schema('public')
      const existing = await index.findOne({ where: { userId, idStore } })

      if (existing) {
        await existing.update({ status: EmployeeStatus.ACTIVE, eId })
      } else {
        await index.create({ userId, idStore, eId, status: EmployeeStatus.ACTIVE })
      }
    } catch (error) {
      console.error('[EmployeeInvitation] store_memberships index not updated:', error instanceof Error ? error.message : error)
    }
  }
}
