import { v4 as uuidv4 } from 'uuid'

import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import { EmployeeError } from '../domain/errors/employee.error'
import { parseInvitationToken } from '../domain/invitation-token'
import {
  EmployeeStatus,
  InvitationStatus,
  SequelizeEmployeeInvitationModel,
  SequelizeEmployeeModel
} from '../infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizeStoreMembershipModel } from '../infrastructure/db/sequelize/models/sequelize-store-membership.model'

export interface PasswordHasher {
  hash (value: string): Promise<string>
  compare (value: string, hash: string): Promise<boolean>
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
    private readonly now: () => Date = () => new Date()
  ) {}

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
    if (invitation.status === InvitationStatus.ACCEPTED && employee.status === EmployeeStatus.ACTIVE && employee.idUser) {
      const owner = await this.findUser(email)
      const sameAccount = Boolean(owner && owner.id === employee.idUser && (
        owner.id === sessionUserId ||
        (password && owner.password && await this.hasher.compare(password, owner.password))
      ))

      if (sameAccount) {
        await this.syncIndex(employee.idUser, store.idStore, employee.eId)
        return { success: true, email, idStore: store.idStore, storeName: store.storeName }
      }
    }

    this.assertUsable(invitation, employee)

    let user = await this.findUser(email)
    const now = this.now()
    const provenBySession = Boolean(user && sessionUserId && user.id === sessionUserId)

    if (!provenBySession && (password.length < MIN_PASSWORD || password.length > 128)) {
      throw new EmployeeError('BAD_USER_INPUT', `La contraseña debe tener entre ${MIN_PASSWORD} y 128 caracteres.`)
    }

    if (user && !provenBySession) {
      if (!user.password || !(await this.hasher.compare(password, user.password))) {
        throw new EmployeeError('ACCOUNT_EXISTS_WRONG_PASSWORD', 'La contraseña no coincide. Inicia sesión con tu cuenta para aceptar la invitación.')
      }
    } else if (!user) {
      const name = (input.name ?? employee.name ?? '').trim().slice(0, 120) || email
      const hashed = await this.hasher.hash(password)
      const id = uuidv4()

      await models.User.schema('public').create({ id, name, email, password: hashed, createdAt: now, updatedAt: now })
      user = { id, name, email, password: hashed }
    }

    // Tenant copy used by tenant-scoped user queries (getUser).
    const tenantUsers = models.User.schema(tenant)
    const tenantUser = await tenantUsers.findOne({ where: { id: user.id } }).catch(() => null)
    if (!tenantUser) {
      await tenantUsers.create({ id: user.id, name: user.name, email: user.email, password: user.password, createdAt: now, updatedAt: now })
        .catch(() => undefined)
    }

    // Consume the token first: a concurrent accept cannot reuse it.
    const [consumed] = await SequelizeEmployeeInvitationModel.schema(tenant).update(
      { status: InvitationStatus.ACCEPTED, acceptedAt: now },
      { where: { idInvitation: invitation.idInvitation, status: ACCEPTABLE } }
    )
    if (consumed !== 1) {
      throw new EmployeeError('INVITATION_ALREADY_USED', 'Esta invitación ya fue utilizada. Inicia sesión.')
    }

    await employee.update({ idUser: user.id, status: EmployeeStatus.ACTIVE, acceptedAt: now })

    await this.syncIndex(user.id, store.idStore, employee.eId)

    return { success: true, email, idStore: store.idStore, storeName: store.storeName }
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
