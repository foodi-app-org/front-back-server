import {
 Op, type Transaction, type WhereOptions
} from 'sequelize'

import { type StoreMembership,SUPERADMIN_ROLE } from '../../../shared/infrastructure/authorization/access-resolver'
import { canFinishCashShift } from '../../../shared/infrastructure/authorization/cash-shift'
import {
 hasPermission, normalizePermissionMap, type PermissionMap
} from '../../../shared/infrastructure/authorization/permission-catalog'
import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import type {
 AccessEventKind, AccessEventReason, AccessEventsPort
} from '../../../shared/infrastructure/realtime/access-events'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import type { SecurityAuditPort } from '../../auth/domain/ports/security-audit.port'
import { SequelizeCashRepository } from '../../cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { WhatsappSessionsService } from '../../whatsapp_sessions/application/whatsapp-sessions.service'
import type { WhatsappGatewayPort } from '../../whatsapp_sessions/domain/whatsapp-gateway.port'
import { WhatsappSessionScope } from '../../whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import { EmployeeError } from '../domain/errors/employee.error'
import {
 createInvitationToken, INVITATION_TTL_HOURS, invitationUrl
} from '../domain/invitation-token'
import type { EmailSenderPort, InvitationMessage } from '../domain/ports/invitation-delivery.port'
import {
  EmployeeStatus,
  InvitationChannel,
  InvitationSenderType,
  InvitationStatus,
  SequelizeEmployeeInvitationModel,
  SequelizeEmployeeModel
} from '../infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizeStoreMembershipModel } from '../infrastructure/db/sequelize/models/sequelize-store-membership.model'
import {
  emailInvitationHtml,
  emailInvitationSubject,
  whatsappInvitationText
} from '../infrastructure/delivery/invitation-templates'
import { indexPendingInvitation, unindexPendingInvitation } from './pending-invitation-index'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const MAX_PAGE_SIZE = 100

export type InvitationSender = 'USER' | 'STORE'

/** Invitation states whose token can still be accepted. */
const LIVE_INVITATION = [InvitationStatus.PENDING, InvitationStatus.SENT, InvitationStatus.FAILED]

interface DeliveryRoute {
  senderType: InvitationSenderType
  senderSessionId: string | null
  remoteSessionId: string | null
}

export interface InviteEmployeeInput {
  name: string
  email: string
  phone?: string | null
  idRole: string
  channel: InvitationChannel
  sender?: InvitationSender | null
}

export interface DeliveryResult {
  channel: InvitationChannel
  senderType: InvitationSenderType
  status: InvitationStatus
  error: string | null
  /** Only returned to the inviter so the link can be shared manually. */
  inviteUrl: string
  expiresAt: Date
}

/**
 * Sending limits for invitations, counted from the invitations actually
 * stored (works across server instances and survives restarts):
 *  - per store: protects people from spam sent through the platform;
 *  - WhatsApp per store: many messages in a row get the number banned;
 *  - per invited person: avoids flooding one inbox/phone with resends.
 * Overridable with INVITE_LIMIT_STORE_PER_HOUR, INVITE_LIMIT_WHATSAPP_PER_HOUR
 * and INVITE_LIMIT_PERSON_PER_HOUR.
 */
export interface InvitationLimits {
  storePerHour: number
  whatsappPerHour: number
  personPerHour: number
}

const limitFromEnv = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value)

  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 10_000 ? Math.floor(parsed) : fallback
}
const INVITATION_WINDOW_MS = 3600_000

export interface InvitationQuota {
  /** Sends allowed per person inside the window. */
  limit: number
  used: number
  remaining: number
  /** When the next send becomes possible; null while there are sends left. */
  nextAvailableAt: Date | null
}

/**
 * Per-person quota from the creation dates of the invitations inside the
 * window. A slot frees up one window after the send that filled it.
 */
export const invitationQuota = (sentInWindow: Date[], limit: number): InvitationQuota => {
  const used = sentInWindow.length
  const remaining = Math.max(0, limit - used)

  if (remaining > 0) return { limit, used, remaining, nextAvailableAt: null }
  const newestFirst = sentInWindow.map(date => date.getTime()).sort((a, b) => b - a)

  return { limit, used, remaining, nextAvailableAt: new Date(newestFirst[limit - 1] + INVITATION_WINDOW_MS) }
}

/** "42 minutos", "1 minuto", "menos de 1 minuto". */
const waitLabel = (ms: number): string => {
  if (ms < 60_000) return 'menos de 1 minuto'
  const minutes = Math.ceil(ms / 60_000)

  return minutes === 1 ? '1 minuto' : `${minutes} minutos`
}

export const invitationLimits = (env: NodeJS.ProcessEnv = process.env): InvitationLimits => ({
  storePerHour: limitFromEnv(env.INVITE_LIMIT_STORE_PER_HOUR, 30),
  whatsappPerHour: limitFromEnv(env.INVITE_LIMIT_WHATSAPP_PER_HOUR, 15),
  personPerHour: limitFromEnv(env.INVITE_LIMIT_PERSON_PER_HOUR, 3)
})

/** Employee actions recorded in the security audit trail. */
export type EmployeeAuditType =
  | 'EMPLOYEE_INVITED'
  | 'EMPLOYEE_INVITATION_RESENT'
  | 'EMPLOYEE_INVITATION_REVOKED'
  | 'EMPLOYEE_ROLE_CHANGED'
  | 'EMPLOYEE_SUSPENDED'
  | 'EMPLOYEE_REACTIVATED'
  | 'EMPLOYEE_REMOVED'
  | 'EMPLOYEE_ACCESS_UNLOCKED'

export interface EmployeesDeps {
  access: StoreMembership
  whatsapp: WhatsappSessionsService
  gateway: WhatsappGatewayPort
  email: EmailSenderPort
  /** Real-time access events (optional: tests and scripts run without it). */
  events?: AccessEventsPort
  now?: () => Date
  /** Retry locks of the employee's account (password attempts, recovery codes). */
  accessLocks?: {
    read: (email: string | null, phone: string | null) => Promise<Array<{ reason: string, retryAt: Date }>>
    clear: (email: string | null, phone: string | null) => Promise<void>
  }
  /** Sending limits (defaults: invitationLimits()). */
  limits?: InvitationLimits
  /** Audit trail of employee actions (optional: scripts/tests may omit it). */
  audit?: SecurityAuditPort
}

/** Only someone who already joined: anybody can invite any e-mail, and its locks belong to that person. */
const hasJoined = (employee: Pick<SequelizeEmployeeModel, 'idUser' | 'status'>): boolean =>
  Boolean(employee.idUser) && (employee.status === EmployeeStatus.ACTIVE || employee.status === EmployeeStatus.SUSPENDED)

interface RoleRow { idRole: string, name: string, state: number, permissions: unknown }

export const normalizeEmail = (value: unknown): string => {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''

  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new EmployeeError('BAD_USER_INPUT', 'Ingresa un correo electrónico válido.')
  }

  return email
}

/** Digits only; 10-digit Colombian mobiles get the 57 prefix. */
export const normalizePhone = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null
  let digits = String(value).replace(/\D/g, '')

  if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`
  if (digits.length < 8 || digits.length > 15) {
    throw new EmployeeError('BAD_USER_INPUT', 'Ingresa un número de WhatsApp válido con indicativo de país.')
  }

  return digits
}

const normalizeName = (value: unknown): string => {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''

  if (name.length < 2 || name.length > 120) {
    throw new EmployeeError('BAD_USER_INPUT', 'El nombre debe tener entre 2 y 120 caracteres.')
  }

  return name
}

/** True when every (view, action) of `target` is also in `actor`. */
export const isPermissionSubset = (target: PermissionMap, actor: PermissionMap): boolean => Object.entries(target).every(([view, actions]) =>
    actions.every(action => hasPermission(actor, view, action) ||
      // `cash` is the part of `finance` about one's own shift: whoever has it in finance can already do it.
      // Taking money out of the drawer (`cash.update`) is `finance.create` there, not `finance.update`.
      (view === 'cash' && hasPermission(actor, 'finance', action === 'update' ? 'create' : action)))
  )

export class EmployeesService {
  private readonly now: () => Date

  constructor (private readonly deps: EmployeesDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  private get access (): StoreMembership { return this.deps.access }

  private get tenant (): string { return getTenantName(this.access.idStore) }

  private get employees () { return SequelizeEmployeeModel.schema(this.tenant) }

  private get invitations () { return SequelizeEmployeeInvitationModel.schema(this.tenant) }

  /* ------------------------------------------------------------ */
  /* Guards                                                        */
  /* ------------------------------------------------------------ */

  private async assignableRole (idRole: unknown): Promise<RoleRow> {
    if (typeof idRole !== 'string' || !idRole.trim()) {
      throw new EmployeeError('BAD_USER_INPUT', 'Selecciona un rol.')
    }

    const role = await models.Role.schema(this.tenant).findOne({
      where: { idRole, idStore: this.access.idStore },
      raw: true
    }) as RoleRow | null

    if (!role || Number(role.state) !== 1) {
      throw new EmployeeError('ROLE_NOT_ASSIGNABLE', 'El rol no existe o está inactivo.')
    }

    if (role.name.trim().toUpperCase() === SUPERADMIN_ROLE) {
      throw new EmployeeError('ROLE_NOT_ASSIGNABLE', 'El rol SUPERADMIN está reservado para el propietario.')
    }

    // Nobody can grant permissions they do not have (privilege escalation).
    if (!this.access.isOwner && !isPermissionSubset(normalizePermissionMap(role.permissions), this.access.permissions)) {
      throw new EmployeeError('ROLE_NOT_ASSIGNABLE', 'No puedes asignar un rol con más permisos que los tuyos.')
    }

    return role
  }

  private async findEmployee (eId: string): Promise<SequelizeEmployeeModel> {
    const employee = typeof eId === 'string'
      ? await this.employees.findOne({ where: { eId, idStore: this.access.idStore } })
      : null

    if (!employee) throw new EmployeeError('EMPLOYEE_NOT_FOUND', 'El empleado no existe.')

    return employee
  }

  /**
   * Owner only: clears the retry counters (password attempts, WhatsApp
   * recovery codes) of the account of an employee who already joined. Audited.
   */
  async unlockAccess (eId: string): Promise<number> {
    if (!this.access.isOwner) throw new EmployeeError('FORBIDDEN', 'Solo el propietario puede desbloquear accesos.')
    const employee = await this.findEmployee(eId)

    if (!this.deps.accessLocks || !employee.eEmail || !hasJoined(employee)) return 0
    const before = await this.deps.accessLocks.read(employee.eEmail, employee.ePhone)

    if (before.length === 0) return 0
    await this.deps.accessLocks.clear(employee.eEmail, employee.ePhone)
    await this.record('EMPLOYEE_ACCESS_UNLOCKED', employee, { reasons: before.map(lock => lock.reason).join(',') })

    return 1
  }

  /** Employee of this store the actor may administer (same guards as edits). */
  async manageableEmployee (eId: string): Promise<SequelizeEmployeeModel> {
    const employee = await this.findEmployee(eId)

    await this.assertManageable(employee)

    return employee
  }

  /** Owner membership and the actor's own membership are immutable here. */
  private async assertManageable (employee: SequelizeEmployeeModel): Promise<void> {
    if (employee.idUser && employee.idUser === this.access.userId) {
      throw new EmployeeError('FORBIDDEN', 'No puedes modificar tu propio acceso.')
    }

    const store = await models.Store.schema('public').findOne({
      attributes: ['id'], where: { idStore: this.access.idStore }, raw: true
    }) as { id: string | null } | null

    if (employee.idUser && store?.id === employee.idUser) {
      throw new EmployeeError('FORBIDDEN', 'El acceso del propietario no puede modificarse.')
    }

    if (employee.idRole && !this.access.isOwner) {
      const role = await models.Role.schema(this.tenant).findOne({ where: { idRole: employee.idRole }, raw: true }) as RoleRow | null

      if (role && !isPermissionSubset(normalizePermissionMap(role.permissions), this.access.permissions)) {
        throw new EmployeeError('FORBIDDEN', 'No puedes administrar a un empleado con más permisos que los tuyos.')
      }
    }
  }

  /** Pushes the change to the employee's open sessions (best effort). */
  /**
   * Audit entry: WHO (actor) did WHAT (type) to WHICH employee, in which store.
   * The employee's name/e-mail at that moment are kept so the history stays
   * readable even if the employee is later removed. Never blocks the action.
   */
  private async record (
    type: EmployeeAuditType,
    employee: SequelizeEmployeeModel,
    details: Record<string, string | number | boolean | null> = {}
  ): Promise<void> {
    await this.deps.audit?.record({
      type,
      userId: employee.idUser ?? null,
      actorId: this.access.userId,
      idStore: this.access.idStore,
      metadata: { eId: employee.eId, employeeName: employee.name ?? null, employeeEmail: employee.eEmail ?? null, ...details }
    }).catch(() => undefined)
  }

  private async notify (
    employee: SequelizeEmployeeModel,
    kind: AccessEventKind,
    reason: AccessEventReason
  ): Promise<void> {
    if (!employee.idUser) return
    await this.deps.events?.publish({ userId: employee.idUser, idStore: this.access.idStore, kind, reason })
  }

  private async syncIndex (employee: SequelizeEmployeeModel): Promise<void> {
    if (!employee.idUser) return

    // Index only (authorization reads the tenant): never fail the command.
    try {
      const index = SequelizeStoreMembershipModel.schema('public')
      const existing = await index.findOne({ where: { userId: employee.idUser, idStore: this.access.idStore } })

      if (existing) {
        await existing.update({ status: employee.status, eId: employee.eId })
      } else {
        await index.create({ userId: employee.idUser, idStore: this.access.idStore, eId: employee.eId, status: employee.status })
      }
    } catch (error) {
      console.error('[Employees] store_memberships index not updated:', error instanceof Error ? error.message : error)
    }
  }

  /* ------------------------------------------------------------ */
  /* Queries                                                       */
  /* ------------------------------------------------------------ */

  async profile (eId: string) {
    const { data } = await this.list({ eId, max: 1 })

    return data[0] ?? null
  }

  async activityActorId (eId: string): Promise<string | null> {
    const employee = await this.findEmployee(eId)

    if (employee.eState <= 0) throw new EmployeeError('EMPLOYEE_NOT_FOUND', 'El empleado no existe.')

    return employee.idUser
  }

  async list (args: { eId?: string, search?: string | null, status?: string | null, page?: number | null, max?: number | null }) {
    const max = Math.min(Math.max(Number(args.max) || 25, 1), MAX_PAGE_SIZE)
    const page = Math.max(Number(args.page) || 1, 1)
    const where: Record<string, unknown> = { idStore: this.access.idStore, eState: { [Op.gt]: 0 } }

    if (args.eId !== undefined) where.eId = args.eId

    if (args.status && Object.values(EmployeeStatus).includes(args.status as EmployeeStatus)) {
      where.status = args.status
    }

    const term = args.search?.trim()

    if (term) {
      const like = { [Op.like]: `%${term.replace(/[%_]/g, '')}%` }

      Object.assign(where, { [Op.or]: [{ name: like }, { eEmail: like }, { ePhone: like }] })
    }

    const { rows, count } = await this.employees.findAndCountAll({
      where: where as WhereOptions,
      order: [['createdAt', 'DESC']],
      limit: max,
      offset: (page - 1) * max
    })
    const roleIds = [...new Set(rows.map(row => row.idRole).filter(Boolean))] as string[]
    const roles = roleIds.length
      ? await models.Role.schema(this.tenant).findAll({ where: { idRole: roleIds }, raw: true }) as RoleRow[]
      : []
    const rolesById = new Map(roles.map(role => [role.idRole, role]))
    const eIds = rows.map(row => row.eId)
    const invitations = eIds.length
      ? await this.invitations.findAll({ where: { eId: eIds }, order: [['createdAt', 'DESC']] })
      : []
    const lastInvitation = new Map<string, SequelizeEmployeeInvitationModel>()
    const personLimit = (this.deps.limits ?? invitationLimits()).personPerHour
    const windowStart = this.now().getTime() - INVITATION_WINDOW_MS
    const sentInWindow = new Map<string, Date[]>()

    for (const invitation of invitations) {
      if (!lastInvitation.has(invitation.eId)) lastInvitation.set(invitation.eId, invitation)
      // Same filter as assertWithinLimits, so the table never promises a send the mutation rejects.
      if (invitation.idStore !== this.access.idStore) continue
      const createdAt = new Date(invitation.createdAt)

      if (createdAt.getTime() < windowStart) continue
      sentInWindow.set(invitation.eId, [...(sentInWindow.get(invitation.eId) ?? []), createdAt])
    }

    const store = await models.Store.schema('public').findOne({
      attributes: ['id'], where: { idStore: this.access.idStore }, raw: true
    }) as { id: string | null } | null
    const totalPages = Math.max(1, Math.ceil(count / max))
    const locks = await Promise.all(rows.map(async row =>
      row.eEmail && this.deps.accessLocks && hasJoined(row)
        ? await this.deps.accessLocks.read(row.eEmail, row.ePhone).catch(() => [])
        : []))

    return {
      data: rows.map((row, index) => {
        const role = row.idRole ? rolesById.get(row.idRole) : undefined
        const invitation = lastInvitation.get(row.eId)

        return {
          eId: row.eId,
          name: row.name,
          email: row.eEmail,
          phone: row.ePhone,
          status: row.status,
          isOwner: Boolean(row.idUser && row.idUser === store?.id),
          isSelf: Boolean(row.idUser && row.idUser === this.access.userId),
          role: role ? { idRole: role.idRole, name: role.name } : null,
          acceptedAt: row.acceptedAt,
          createdAt: row.createdAt,
          lastInvitation: invitation ? this.invitationView(invitation) : null,
          invitationQuota: invitationQuota(sentInWindow.get(row.eId) ?? [], personLimit),
          accessLocks: locks[index]
        }
      }),
      pagination: { totalRecords: count, totalPages, currentPage: Math.min(page, totalPages) }
    }
  }

  private invitationView (invitation: SequelizeEmployeeInvitationModel) {
    const expired = invitation.expiresAt.getTime() < this.now().getTime() &&
      [InvitationStatus.PENDING, InvitationStatus.SENT].includes(invitation.status)

    return {
      idInvitation: invitation.idInvitation,
      channel: invitation.channel,
      senderType: invitation.senderType,
      recipient: invitation.recipient,
      status: expired ? InvitationStatus.EXPIRED : invitation.status,
      error: invitation.error,
      sentAt: invitation.sentAt,
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      createdAt: invitation.createdAt
    }
  }

  async history (eId?: string | null) {
    const where: Record<string, unknown> = { idStore: this.access.idStore }

    if (eId) where.eId = eId
    const rows = await this.invitations.findAll({ where, order: [['createdAt', 'DESC']], limit: 200 })

    return rows.map(row => this.invitationView(row))
  }

  /* ------------------------------------------------------------ */
  /* Commands                                                      */
  /* ------------------------------------------------------------ */

  async invite (input: InviteEmployeeInput): Promise<{ eId: string, delivery: DeliveryResult }> {
    const name = normalizeName(input.name)
    const email = normalizeEmail(input.email)
    const phone = normalizePhone(input.phone)
    const role = await this.assignableRole(input.idRole)

    if (input.channel === InvitationChannel.WHATSAPP && !phone) {
      throw new EmployeeError('BAD_USER_INPUT', 'Para invitar por WhatsApp ingresa el número del empleado.')
    }

    await this.assertNotStoreOwner(email)

    let employee = await this.employees.findOne({
      where: { idStore: this.access.idStore, eEmail: email, eState: { [Op.gt]: 0 } }
    })

    if (employee?.status === EmployeeStatus.ACTIVE || employee?.status === EmployeeStatus.SUSPENDED) {
      throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'Este correo ya pertenece a un empleado del comercio.')
    }

    // Before touching the employee: a rejected send must not leave an
    // "invited" employee without invitation in the list.
    await this.assertWithinLimits(employee?.eId ?? null, input.channel)
    // FV-04: same for the sender (WhatsApp not linked or disconnected, unknown channel).
    const route = await this.resolveRoute(input.channel, input.sender ?? null)

    if (employee) {
      // Compare-and-set: if the invitee accepted between the read above and this write, the employee is active
      // and must not go back to INVITED nor get a role without `changeAccessAfterCashClose`.
      const [marked] = await this.employees.update(
        { name, ePhone: phone, idRole: role.idRole, status: EmployeeStatus.INVITED, invitedBy: this.access.userId },
        { where: { eId: employee.eId, idStore: this.access.idStore, status: [EmployeeStatus.INVITED, EmployeeStatus.REVOKED], eState: 1 } }
      )

      if (marked !== 1) {
        throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'Este correo ya pertenece a un empleado del comercio.')
      }
      await employee.reload()
    } else {
      employee = await this.employees.create({
        idStore: this.access.idStore,
        name,
        eEmail: email,
        ePhone: phone,
        idRole: role.idRole,
        status: EmployeeStatus.INVITED,
        eState: 1,
        invitedBy: this.access.userId
      })
    }

    const delivery = await this.issueAndDeliver(employee, role, input.channel, input.sender ?? null, route)

    await this.record('EMPLOYEE_INVITED', employee, { role: role.name, channel: input.channel, delivery: delivery.status })

    return { eId: employee.eId, delivery }
  }

  async resend (
    eId: string,
    channel: InvitationChannel,
    sender?: InvitationSender | null,
    phone?: string | null
  ): Promise<DeliveryResult> {
    const employee = await this.findEmployee(eId)

    if (employee.status !== EmployeeStatus.INVITED) {
      throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'Solo se pueden reenviar invitaciones pendientes.')
    }

    // Corrects a mistyped number before sending again (pending invitations only).
    if (phone !== undefined && phone !== null && phone !== '') {
      const normalized = normalizePhone(phone)

      if (normalized !== employee.ePhone) await employee.update({ ePhone: normalized })
    }

    if (channel === InvitationChannel.WHATSAPP && !employee.ePhone) {
      throw new EmployeeError('BAD_USER_INPUT', 'El empleado no tiene número de WhatsApp registrado.')
    }

    const role = await this.assignableRole(employee.idRole)
    const delivery = await this.issueAndDeliver(employee, role, channel, sender ?? null)

    await this.record('EMPLOYEE_INVITATION_RESENT', employee, { channel, delivery: delivery.status })

    return delivery
  }

  async revokeInvitation (eId: string): Promise<boolean> {
    const employee = await this.findEmployee(eId)

    if (employee.status !== EmployeeStatus.INVITED) {
      throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'La invitación ya fue aceptada.')
    }

    // FV-06: compare-and-set. If the invitee accepted between the read above and this write, the revocation
    // fails instead of silently overwriting (or being overwritten by) the activation.
    const [revoked] = await this.employees.update(
      { status: EmployeeStatus.REVOKED },
      { where: { eId: employee.eId, idStore: this.access.idStore, status: EmployeeStatus.INVITED } }
    )

    if (revoked !== 1) {
      throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'La invitación ya fue aceptada.')
    }
    await employee.reload()
    await this.revokePending(employee.eId)
    await unindexPendingInvitation(this.access.idStore, employee.eId)
    await this.record('EMPLOYEE_INVITATION_REVOKED', employee)

    return true
  }

  private async changeAccessAfterCashClose (
    employee: SequelizeEmployeeModel,
    apply: (transaction?: Transaction) => Promise<unknown>
  ): Promise<void> {
    if (!employee.idUser) {
      await apply()

      return
    }
    await new SequelizeCashRepository(this.access.idStore).beforeEmployeeAccessChange(
      employee.eId,
      employee.idUser,
      apply,
      () => { throw new EmployeeError('CASH_SHIFT_ACTIVE', 'El empleado tiene un turno de caja pendiente. Completa el cierre de caja antes de quitarle el acceso.') }
    )
  }

  async updateRole (eId: string, idRole: string) {
    const employee = await this.findEmployee(eId)

    await this.assertManageable(employee)
    const role = await this.assignableRole(idRole)
    const previous = employee.idRole
      ? await models.Role.schema(this.tenant).findOne({ attributes: ['name'], where: { idRole: employee.idRole }, raw: true }) as { name: string } | null
      : null
    const nextPermissions = normalizePermissionMap(role.permissions)
    const apply = (transaction?: Transaction) => employee.update({ idRole: role.idRole }, { transaction })

    if (canFinishCashShift(nextPermissions)) await apply()
    else await this.changeAccessAfterCashClose(employee, apply)
    await this.notify(employee, 'CHANGED', 'ROLE_CHANGED')
    await this.record('EMPLOYEE_ROLE_CHANGED', employee, { from: previous?.name ?? null, to: role.name })

    return { eId: employee.eId, role: { idRole: role.idRole, name: role.name } }
  }

  async setStatus (eIds: string[], status: EmployeeStatus.SUSPENDED | EmployeeStatus.ACTIVE): Promise<number> {
    if (!Array.isArray(eIds) || eIds.length === 0 || eIds.length > 100) {
      throw new EmployeeError('BAD_USER_INPUT', 'Selecciona entre 1 y 100 empleados.')
    }

    let affected = 0

    for (const eId of new Set(eIds)) {
      const employee = await this.findEmployee(eId)

      await this.assertManageable(employee)

      const from = status === EmployeeStatus.SUSPENDED ? EmployeeStatus.ACTIVE : EmployeeStatus.SUSPENDED

      if (employee.status !== from) continue

      if (status === EmployeeStatus.SUSPENDED) {
        await this.changeAccessAfterCashClose(employee, transaction => employee.update({ status }, { transaction }))
      } else await employee.update({ status })
      if (status === EmployeeStatus.SUSPENDED) await this.notify(employee, 'REVOKED', 'SUSPENDED')
      else await this.notify(employee, 'CHANGED', 'PERMISSIONS_CHANGED')
      await this.record(status === EmployeeStatus.SUSPENDED ? 'EMPLOYEE_SUSPENDED' : 'EMPLOYEE_REACTIVATED', employee)
      await this.syncIndex(employee)
      affected++
    }

    return affected
  }

  async remove (eIds: string[]): Promise<number> {
    if (!Array.isArray(eIds) || eIds.length === 0 || eIds.length > 100) {
      throw new EmployeeError('BAD_USER_INPUT', 'Selecciona entre 1 y 100 empleados.')
    }

    let affected = 0

    for (const eId of new Set(eIds)) {
      const employee = await this.findEmployee(eId)

      await this.assertManageable(employee)
      await this.changeAccessAfterCashClose(employee, transaction =>
        employee.update({ status: EmployeeStatus.REVOKED, eState: 0 }, { transaction })
      )
      await this.revokePending(employee.eId)
      await unindexPendingInvitation(this.access.idStore, employee.eId)
      await this.notify(employee, 'REVOKED', 'REMOVED')
      await this.record('EMPLOYEE_REMOVED', employee)
      await this.syncIndex(employee)
      affected++
    }

    return affected
  }

  /* ------------------------------------------------------------ */
  /* Invitation issuing and delivery                               */
  /* ------------------------------------------------------------ */

  /** The owner already has full access: inviting their own email is a mistake. */
  private async assertNotStoreOwner (email: string): Promise<void> {
    if (!email) return
    const store = await models.Store.schema('public').findOne({
      attributes: ['id'], where: { idStore: this.access.idStore }, raw: true
    }) as { id: string } | null

    if (!store?.id) return
    const owner = await models.User.schema('public').findOne({
      attributes: ['email'], where: { id: store.id }, raw: true
    }) as { email: string } | null

    if (owner?.email && owner.email.trim().toLowerCase() === email) {
      throw new EmployeeError('BAD_USER_INPUT', 'Ese correo es del propietario del comercio; ya tiene acceso total.')
    }
  }

  /**
   * Rejects the send when the store, its WhatsApp or the invited person
   * already reached the hourly limit. Every invitation (first send or
   * resend, delivered or failed) counts.
   */
  private async assertWithinLimits (eId: string | null, channel: InvitationChannel): Promise<void> {
    const limits = this.deps.limits ?? invitationLimits()
    const now = this.now().getTime()
    const since = new Date(now - INVITATION_WINDOW_MS)
    const recent = { idStore: this.access.idStore, createdAt: { [Op.gte]: since } }
    const forPerson = eId
      ? await this.invitations.findAll({ attributes: ['createdAt'], where: { ...recent, eId } })
      : []
    const quota = invitationQuota(forPerson.map(invitation => new Date(invitation.createdAt)), limits.personPerHour)

    if (quota.nextAvailableAt) {
      const wait = waitLabel(quota.nextAvailableAt.getTime() - now)

      throw new EmployeeError(
        'RATE_LIMITED',
        `Ya enviaste ${quota.used} de ${quota.limit} invitaciones permitidas a esta persona en la última hora y no quedan envíos. Podrás reenviarla en ${wait}.`
      )
    }

    if (channel === InvitationChannel.WHATSAPP) {
      const byWhatsapp = await this.invitations.count({ where: { ...recent, channel: InvitationChannel.WHATSAPP } })

      if (byWhatsapp >= limits.whatsappPerHour) {
        throw new EmployeeError('RATE_LIMITED', `Llegaste al límite de ${limits.whatsappPerHour} invitaciones por WhatsApp por hora (protege tu número de un bloqueo). Usa el correo o espera un rato.`)
      }
    }

    const forStore = await this.invitations.count({ where: recent })

    if (forStore >= limits.storePerHour) {
      throw new EmployeeError('RATE_LIMITED', `Llegaste al límite de ${limits.storePerHour} invitaciones por hora para este comercio. Espera un rato e inténtalo de nuevo.`)
    }
  }

  private async revokePending (eId: string): Promise<void> {
    await this.invitations.update(
      { status: InvitationStatus.REVOKED },
      { where: { eId, status: LIVE_INVITATION } }
    )
  }

  /**
   * Sender of a delivery, resolved and authorized before anything is written (employee, token or invitation).
   * Throws SENDER_NOT_AVAILABLE / BAD_USER_INPUT.
   */
  private async resolveRoute (channel: InvitationChannel, sender: InvitationSender | null): Promise<DeliveryRoute> {
    if (!Object.values(InvitationChannel).includes(channel)) {
      throw new EmployeeError('BAD_USER_INPUT', 'Canal de invitación no válido.')
    }
    if (channel !== InvitationChannel.WHATSAPP) {
      return { senderType: InvitationSenderType.SYSTEM, senderSessionId: null, remoteSessionId: null }
    }

    const scope = sender === 'STORE' ? WhatsappSessionScope.STORE : WhatsappSessionScope.USER
    const resolved = await this.deps.whatsapp.resolveSender(scope)

    if (!resolved.row) {
      throw new EmployeeError('SENDER_NOT_AVAILABLE', scope === WhatsappSessionScope.STORE
        ? 'No tienes acceso al WhatsApp del comercio o no está vinculado.'
        : 'Primero vincula tu WhatsApp.')
    }
    if (!resolved.ready) {
      throw new EmployeeError('SENDER_NOT_AVAILABLE', 'El WhatsApp seleccionado no está conectado. Escanea el QR o usa el correo.')
    }

    return {
      senderType: scope === WhatsappSessionScope.STORE ? InvitationSenderType.STORE : InvitationSenderType.USER,
      senderSessionId: resolved.row.id,
      remoteSessionId: resolved.row.remoteSessionId
    }
  }

  private async issueAndDeliver (
    employee: SequelizeEmployeeModel,
    role: RoleRow,
    channel: InvitationChannel,
    sender: InvitationSender | null,
    /** invite() already checked the limits and resolved the sender before creating the employee. */
    resolved?: DeliveryRoute
  ): Promise<DeliveryResult> {
    // Limits first: never prepare a sender or a token for a send that fails.
    if (!resolved) await this.assertWithinLimits(employee.eId, channel)

    // Resolve and authorize the sender before creating a token.
    const { senderType, senderSessionId, remoteSessionId } = resolved ?? await this.resolveRoute(channel, sender)

    await this.revokePending(employee.eId)

    const { token, tokenHash } = createInvitationToken(this.access.idStore)
    const expiresAt = new Date(this.now().getTime() + INVITATION_TTL_HOURS * 3600_000)
    const recipient = channel === InvitationChannel.WHATSAPP ? employee.ePhone! : employee.eEmail!
    const invitation = await this.invitations.create({
      eId: employee.eId,
      idStore: this.access.idStore,
      tokenHash,
      channel,
      senderType,
      senderUserId: this.access.userId,
      senderSessionId,
      recipient,
      status: InvitationStatus.PENDING,
      expiresAt,
      createdBy: this.access.userId
    })

    // FV-07 (best effort): a concurrent send may have issued its token between `revokePending` above and this
    // insert. Only the newest link stays valid; on an exact timestamp tie the greater `idInvitation` wins, so
    // exactly one survives. `createdAt` comes from each process clock: skewed clocks can still pick the "wrong"
    // survivor, and without a partial unique index two live links remain possible between these statements.
    await this.invitations.update(
      { status: InvitationStatus.REVOKED },
      {
        where: {
          eId: employee.eId,
          status: LIVE_INVITATION,
          [Op.or]: [
            { createdAt: { [Op.lt]: invitation.createdAt } },
            { createdAt: invitation.createdAt, idInvitation: { [Op.lt]: invitation.idInvitation } }
          ]
        }
      }
    )
    // Same order seen from the losing side: a live link that outranks this one may not have seen it (its own
    // revocation ran before this insert landed), so this one steps aside.
    const outranked = await this.invitations.count({
      where: {
        eId: employee.eId,
        status: LIVE_INVITATION,
        [Op.or]: [
          { createdAt: { [Op.gt]: invitation.createdAt } },
          { createdAt: invitation.createdAt, idInvitation: { [Op.gt]: invitation.idInvitation } }
        ]
      }
    })

    if (outranked > 0) {
      await this.invitations.update(
        { status: InvitationStatus.REVOKED },
        { where: { idInvitation: invitation.idInvitation, status: InvitationStatus.PENDING } }
      )
    }
    // The employee was read before these writes: the invitee may have accepted the previous link, or the store
    // revoked the invitation, meanwhile. A link for someone who is no longer INVITED is dead: it is withdrawn.
    const current = await this.employees.findOne({
      attributes: ['status', 'eState'], where: { eId: employee.eId, idStore: this.access.idStore }, raw: true
    }) as { status: EmployeeStatus, eState: number } | null
    let stillInvited = current?.status === EmployeeStatus.INVITED && Number(current.eState) === 1

    // ACTIVE without an accepted invitation is an acceptance in progress (`activate` claims the employee before
    // consuming the token). Its link was revoked above or is this very one: if it fails it goes back to INVITED
    // and needs this link, so it is not withdrawn.
    if (current?.status === EmployeeStatus.ACTIVE && Number(current.eState) === 1) {
      const accepted = await this.invitations.count({ where: { eId: employee.eId, status: InvitationStatus.ACCEPTED } })

      if (accepted === 0) stillInvited = true
    }
    if (!stillInvited) {
      await this.invitations.update(
        { status: InvitationStatus.REVOKED },
        { where: { idInvitation: invitation.idInvitation, status: InvitationStatus.PENDING } }
      )
    }
    await invitation.reload()

    // Superseded, revoked or accepted before sending: its link is not delivered and the pending index (already
    // written by the send that won, or cleared by the revocation or the acceptance) is left alone.
    if (invitation.status !== InvitationStatus.PENDING) {
      const joined = current?.status === EmployeeStatus.ACTIVE || current?.status === EmployeeStatus.SUSPENDED
      const status = stillInvited ? invitation.status : joined ? InvitationStatus.ACCEPTED : InvitationStatus.REVOKED

      return { channel, senderType, status, error: null, inviteUrl: invitationUrl(token), expiresAt }
    }

    // Lets the invitee find it after signing in (e.g. /merchant) without the link.
    await indexPendingInvitation({ email: employee.eEmail, idStore: this.access.idStore, eId: employee.eId, expiresAt })

    const store = await models.Store.schema('public').findOne({
      attributes: ['storeName'], where: { idStore: this.access.idStore }, raw: true
    }) as { storeName: string } | null
    const message: InvitationMessage = {
      employeeName: employee.name ?? employee.eEmail ?? '',
      storeName: store?.storeName ?? 'Tu comercio',
      roleName: role.name,
      url: invitationUrl(token),
      expiresAt
    }
    let error: string | null = null

    try {
      if (channel === InvitationChannel.WHATSAPP) {
        const result = await this.deps.gateway.send(remoteSessionId!, recipient, whatsappInvitationText(message))

        if (!result.ok) error = result.message
      } else {
        await this.deps.email.send({ to: recipient, subject: emailInvitationSubject(message), html: emailInvitationHtml(message) })
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message.slice(0, 250) : 'No fue posible enviar la invitación.'
    }

    // FV-05: the provider answered after an external wait. The invitation may have been revoked, replaced or even
    // accepted meanwhile: the delivery result is written only while it is still PENDING, never over a final state.
    const delivered = error ? InvitationStatus.FAILED : InvitationStatus.SENT
    const [written] = await this.invitations.update(
      { status: delivered, error, sentAt: error ? null : this.now() },
      { where: { idInvitation: invitation.idInvitation, status: InvitationStatus.PENDING } }
    )

    await invitation.reload()
    const status = written === 1 ? delivered : invitation.status

    return { channel, senderType, status, error, inviteUrl: message.url, expiresAt }
  }
}
