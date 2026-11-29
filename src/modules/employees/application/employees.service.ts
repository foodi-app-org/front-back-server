import type { AccessEventKind, AccessEventReason, AccessEventsPort } from '../../../shared/infrastructure/realtime/access-events'
import { Op, type WhereOptions } from 'sequelize'

import { SUPERADMIN_ROLE, type StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { hasPermission, normalizePermissionMap, type PermissionMap } from '../../../shared/infrastructure/authorization/permission-catalog'
import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import type { WhatsappSessionsService } from '../../whatsapp_sessions/application/whatsapp-sessions.service'
import { WhatsappSessionScope } from '../../whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import type { WhatsappGatewayPort } from '../../whatsapp_sessions/domain/whatsapp-gateway.port'
import { EmployeeError } from '../domain/errors/employee.error'
import { createInvitationToken, INVITATION_TTL_HOURS, invitationUrl } from '../domain/invitation-token'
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
import { indexPendingInvitation, unindexPendingInvitation } from './pending-invitation-index'
import {
  emailInvitationHtml,
  emailInvitationSubject,
  whatsappInvitationText
} from '../infrastructure/delivery/invitation-templates'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const MAX_PAGE_SIZE = 100

export type InvitationSender = 'USER' | 'STORE'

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

export interface EmployeesDeps {
  access: StoreMembership
  whatsapp: WhatsappSessionsService
  gateway: WhatsappGatewayPort
  email: EmailSenderPort
  /** Real-time access events (optional: tests and scripts run without it). */
  events?: AccessEventsPort
  now?: () => Date
}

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
export const isPermissionSubset = (target: PermissionMap, actor: PermissionMap): boolean => {
  return Object.entries(target).every(([view, actions]) =>
    actions.every(action => hasPermission(actor, view, action))
  )
}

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

  async list (args: { search?: string | null, status?: string | null, page?: number | null, max?: number | null }) {
    const max = Math.min(Math.max(Number(args.max) || 25, 1), MAX_PAGE_SIZE)
    const page = Math.max(Number(args.page) || 1, 1)
    const where: Record<string, unknown> = { idStore: this.access.idStore, eState: { [Op.gt]: 0 } }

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
    for (const invitation of invitations) {
      if (!lastInvitation.has(invitation.eId)) lastInvitation.set(invitation.eId, invitation)
    }

    const store = await models.Store.schema('public').findOne({
      attributes: ['id'], where: { idStore: this.access.idStore }, raw: true
    }) as { id: string | null } | null

    const totalPages = Math.max(1, Math.ceil(count / max))

    return {
      data: rows.map(row => {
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
          lastInvitation: invitation ? this.invitationView(invitation) : null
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

    if (employee) {
      await employee.update({ name, ePhone: phone, idRole: role.idRole, status: EmployeeStatus.INVITED, invitedBy: this.access.userId })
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

    const delivery = await this.issueAndDeliver(employee, role, input.channel, input.sender ?? null)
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
    return await this.issueAndDeliver(employee, role, channel, sender ?? null)
  }

  async revokeInvitation (eId: string): Promise<boolean> {
    const employee = await this.findEmployee(eId)

    if (employee.status !== EmployeeStatus.INVITED) {
      throw new EmployeeError('EMPLOYEE_ALREADY_ACTIVE', 'La invitación ya fue aceptada.')
    }

    await this.revokePending(employee.eId)
    await employee.update({ status: EmployeeStatus.REVOKED })
    await unindexPendingInvitation(this.access.idStore, employee.eId)
    return true
  }

  async updateRole (eId: string, idRole: string) {
    const employee = await this.findEmployee(eId)
    await this.assertManageable(employee)
    const role = await this.assignableRole(idRole)
    await employee.update({ idRole: role.idRole })
    await this.notify(employee, 'CHANGED', 'ROLE_CHANGED')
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

      await employee.update({ status })
      if (status === EmployeeStatus.SUSPENDED) await this.notify(employee, 'REVOKED', 'SUSPENDED')
      else await this.notify(employee, 'CHANGED', 'PERMISSIONS_CHANGED')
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
      await this.revokePending(employee.eId)
      await employee.update({ status: EmployeeStatus.REVOKED, eState: 0 })
      await unindexPendingInvitation(this.access.idStore, employee.eId)
      await this.notify(employee, 'REVOKED', 'REMOVED')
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

  private async revokePending (eId: string): Promise<void> {
    await this.invitations.update(
      { status: InvitationStatus.REVOKED },
      { where: { eId, status: [InvitationStatus.PENDING, InvitationStatus.SENT, InvitationStatus.FAILED] } }
    )
  }

  private async issueAndDeliver (
    employee: SequelizeEmployeeModel,
    role: RoleRow,
    channel: InvitationChannel,
    sender: InvitationSender | null
  ): Promise<DeliveryResult> {
    if (!Object.values(InvitationChannel).includes(channel)) {
      throw new EmployeeError('BAD_USER_INPUT', 'Canal de invitación no válido.')
    }

    // Resolve and authorize the sender before creating a token.
    let senderType = InvitationSenderType.SYSTEM
    let senderSessionId: string | null = null
    let remoteSessionId: string | null = null

    if (channel === InvitationChannel.WHATSAPP) {
      const scope = sender === 'STORE' ? WhatsappSessionScope.STORE : WhatsappSessionScope.USER
      const resolved = await this.deps.whatsapp.resolveSender(scope)

      if (!resolved.row) {
        throw new EmployeeError('SENDER_NOT_AVAILABLE', scope === WhatsappSessionScope.STORE
          ? 'No tienes acceso al WhatsApp del comercio o no está vinculado.'
          : 'Primero vincula tu WhatsApp.')
      }

      senderType = scope === WhatsappSessionScope.STORE ? InvitationSenderType.STORE : InvitationSenderType.USER
      senderSessionId = resolved.row.id
      remoteSessionId = resolved.row.remoteSessionId

      if (!resolved.ready) {
        throw new EmployeeError('SENDER_NOT_AVAILABLE', 'El WhatsApp seleccionado no está conectado. Escanea el QR o usa el correo.')
      }
    }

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

    const status = error ? InvitationStatus.FAILED : InvitationStatus.SENT
    await invitation.update({ status, error, sentAt: error ? null : this.now() })

    return { channel, senderType, status, error, inviteUrl: message.url, expiresAt }
  }
}
