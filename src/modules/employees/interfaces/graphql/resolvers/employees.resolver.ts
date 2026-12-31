import { createHash } from 'node:crypto'

import { loadStoreTimezone } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { employeeCashSessionActivity, employeeCashSessions } from '@modules/sales/infrastructure/queries/employee-cash-sessions'
import { employeeSalesAnalytics } from '@modules/sales/infrastructure/queries/employee-sales-analytics'

import {
 accessStatusOf, isValidStoreId, listUserStores
} from '../../../../../shared/infrastructure/authorization/access-resolver'
import { loadAccess, requirePermission } from '../../../../../shared/infrastructure/authorization/authorize'
import {
 MUTATION_POLICIES, type OperationPolicy,
QUERY_POLICIES
} from '../../../../../shared/infrastructure/authorization/operation-policies'
import {
 ACTION_LABELS, hasPermission, PERMISSION_ACTIONS, PERMISSION_VIEWS
} from '../../../../../shared/infrastructure/authorization/permission-catalog'
import { getEmailSender, isEmailConfigured } from '../../../../../shared/infrastructure/mail/email-sender.factory'
import { pubsubAccessEvents } from '../../../../../shared/infrastructure/realtime/access-events'
import { authRateLimiter } from '../../../../../shared/infrastructure/security/rate-limiter'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { SequelizeUserSecurityRepository } from '../../../../auth/infrastructure/repositories/sequelize-user-security.repository'
import {
 clearAccessLocks, clearLoginAttempts, LOGIN_EMAIL_LIMIT, readAccessLocks
} from '../../../../auth/infrastructure/services/access-locks'
import { BcryptEncrypterService } from '../../../../auth/infrastructure/services/encrypter.service'
import {
 AuthCollaborators, AuthServices, passwordRecoveryOptions
} from '../../../../auth/infrastructure/services/index'
import { SequelizeRecoveryDirectory } from '../../../../auth/infrastructure/services/password-recovery-directory'
import { clearRefreshCookie } from '../../../../auth/interfaces/res/cookies/refresh-token.cookie'
import { DevicePairingError } from '../../../../device_pairing/domain/device-pairing'
import { deviceOriginOf } from '../../../../device_pairing/interfaces/http/device-origin'
import { devicePairing } from '../../../../device_pairing/main/device-pairing.factory'
import { WhatsappSessionsService } from '../../../../whatsapp_sessions/application/whatsapp-sessions.service'
import { getWhatsappGateway } from '../../../../whatsapp_sessions/infrastructure/gateway'
import {
  type AccessDevicePort,
  DevicePairingRequired,
  GenerateEmployeeAccessQRUseCase,
  GetEmployeeAccessQRStatusUseCase,
  maskEmail,
  RedeemEmployeeAccessQRUseCase,
  RevokeEmployeeAccessQRUseCase
} from '../../../application/employee-access.use-cases'
import { listEmployeeActivity } from '../../../application/employee-activity'
import {
 EmployeesService, type InvitationSender, type InviteEmployeeInput
} from '../../../application/employees.service'
import { InvitationAcceptanceService, type PasswordAttempts } from '../../../application/invitation-acceptance.service'
import { StoreOwnershipService, type TransferOwnershipInput } from '../../../application/store-ownership.service'
import { EmployeeError } from '../../../domain/errors/employee.error'
import { invitationBaseUrl } from '../../../domain/invitation-token'
import type { EmailSenderPort } from '../../../domain/ports/invitation-delivery.port'
import { EmployeeStatus, type InvitationChannel } from '../../../infrastructure/db/sequelize/models/sequelize-employee.model'

let emailSender: EmailSenderPort = getEmailSender()

/** Test seam for the email transport. */
export const setInvitationEmailSender = (sender: EmailSenderPort): void => {
  emailSender = sender
}

const passwordAttempts: PasswordAttempts = {
  reserve: async email => (await authRateLimiter.consume(`${LOGIN_EMAIL_LIMIT.name}:${email.trim().toLowerCase()}`, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).allowed,
  clear: async email => { await clearLoginAttempts(email) }
}
const acceptance = new InvitationAcceptanceService(
  new BcryptEncrypterService(),
  () => new Date(),
  new SequelizeUserSecurityRepository(),
  AuthCollaborators.audit,
  passwordAttempts
)
const toView = (type: 'QUERY' | 'MUTATION') => ([name, policy]: [string, OperationPolicy]) => ({
  name,
  type,
  kind: policy.kind,
  anyOf: policy.kind === 'permission' ? policy.anyOf.map(([view, action]) => `${view}.${action}`) : []
})
/** Static: the same table the authorization layer enforces. */
const OPERATION_POLICY_VIEWS = [
  ...Object.entries(QUERY_POLICIES).map(toView('QUERY')),
  ...Object.entries(MUTATION_POLICIES).map(toView('MUTATION'))
]
const service = (context: GraphQLContext): EmployeesService => {
  // The policy layer already loaded a valid membership.
  const access = context.access ?? requirePermission(context, 'employees', 'read')
  const gateway = getWhatsappGateway()

  return new EmployeesService({
    access,
    gateway,
    whatsapp: new WhatsappSessionsService(access, gateway),
    email: emailSender,
    events: pubsubAccessEvents(context.pubsub),
    audit: AuthCollaborators.audit,
    accessLocks: { read: readAccessLocks, clear: clearAccessLocks }
  })
}
const employeeCashScope = async (eId: string, context: GraphQLContext) => {
  requirePermission(context, 'employees', 'read')
  requirePermission(context, 'finance', 'read')
  const access = requirePermission(context, 'orders', 'read')
  const employeeId = await service(context).activityActorId(eId)

  if (employeeId !== access.userId && !access.isOwner && !hasPermission(access.permissions, 'orders', 'read_all')) {
    throw new EmployeeError('FORBIDDEN', 'Tu rol no puede consultar los turnos de otros empleados.')
  }

  return { access, employeeId }
}
const cashPage = (page: number | null | undefined): number => Math.max(1, page ?? 1)
const affected = (affectedCount: number) => ({ success: true, affectedCount })

/* ---------------- temporary access by QR ---------------- */

const clientIp = (context?: GraphQLContext): string => String(context?.req?.ip ?? 'unknown')
const throttle = async (bucket: string, key: string, limit: number, windowMinutes = 15): Promise<void> => {
  const result = await authRateLimiter.consume(`${bucket}:${key}`, limit, windowMinutes * 60_000)

  if (!result.allowed) {
    throw new EmployeeError('RATE_LIMITED', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.')
  }
}
/** Per-token bucket without keeping the raw token in memory. */
const tokenKey = (token: unknown): string => createHash('sha256').update(String(token ?? '')).digest('hex').slice(0, 32)
/** Only a GLOBAL session proves identity (never another temporary one). */
const globalSessionUser = (context?: GraphQLContext): string | null =>
  context?.temporarySession ? null : context?.User?.id ?? null
const accessAdminDeps = (context: GraphQLContext) => {
  const access = context.access ?? requirePermission(context, 'employees', 'update')

  return {
    access,
    employees: service(context),
    audit: AuthCollaborators.audit,
    sessions: AuthCollaborators.temporarySessionRepository,
    revokeSessions: AuthServices.revokeTemporarySession,
    events: pubsubAccessEvents(context.pubsub),
    baseUrl: invitationBaseUrl
  }
}
/** Device pairing of the device redeeming the access (cookie and address of this request). */
const accessDevice = (context: GraphQLContext): AccessDevicePort => {
  const origin = deviceOriginOf(context?.req)

  return {
    admit: async (idStore) => {
      try {
        return await devicePairing().admit(idStore, origin)
      } catch (error) {
        if (error instanceof DevicePairingError && error.code === 'DEVICE_NOT_PAIRED') throw new DevicePairingRequired()
        throw error
      }
    },
    needsPairing: async (idStore) => {
      const status = await devicePairing().status(idStore, origin)

      return status.required && !status.paired
    },
    linkTemporarySession: async (pairedDeviceId, sessionId) => {
      await devicePairing().linkSession(pairedDeviceId, { temporarySessionId: sessionId })
    }
  }
}
const redemption = new RedeemEmployeeAccessQRUseCase({
  accounts: AuthCollaborators.accountRepository,
  security: AuthCollaborators.userSecurityRepository,
  hasher: AuthCollaborators.encrypter,
  attempts: passwordAttempts,
  mailer: AuthCollaborators.mailer,
  audit: AuthCollaborators.audit,
  createSession: AuthServices.createTemporarySession,
  resets: AuthCollaborators.passwordResetRepository,
  emailEnabled: () => passwordRecoveryOptions().email,
  whatsapp: new SequelizeRecoveryDirectory(getWhatsappGateway)
})

export const employeesResolvers = {
  Query: {
    myAccess: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const access = context.access ?? await loadAccess(context)

      if (!access) return null

      return {
        idStore: access.idStore,
        isOwner: access.isOwner,
        role: access.role,
        permissions: access.permissions
      }
    },

    myStores: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await listUserStores(context.User!.id),

    employeeActivity: async (
      _: unknown,
      args: { eId?: string | null, performedBy?: boolean | null, page?: number | null, max?: number | null },
      context: GraphQLContext
    ) => {
      const access = requirePermission(context, 'employees', 'read')

      if (args.performedBy) {
        if (!args.eId) throw new EmployeeError('BAD_USER_INPUT', 'Selecciona un empleado.')
        const actorId = await service(context).activityActorId(args.eId)

        if (!actorId) return { data: [], total: 0 }

        return await listEmployeeActivity(access.idStore, { actorId, page: args.page, max: args.max })
      }

      return await listEmployeeActivity(access.idStore, args)
    },

    myPendingInvitations: async (_: unknown, __: unknown, context: GraphQLContext) =>
      (await acceptance.listForAccount(context.User?.id ?? null)).items,

    myPendingInvitationsPage: async (_: unknown, args: { page?: number | null, max?: number | null }, context: GraphQLContext) =>
      await acceptance.listForAccount(context.User?.id ?? null, args.page ?? 0, args.max ?? 20),

    myAccessStatus: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const idStore = typeof context.restaurant === 'string' ? context.restaurant.trim() : ''

      if (!idStore || !isValidStoreId(idStore) || !context.User?.id) return 'NONE'

      return await accessStatusOf(context.User.id, idStore)
    },

    permissionCatalog: () => ({
      actions: [...PERMISSION_ACTIONS],
      actionLabels: ACTION_LABELS,
      views: PERMISSION_VIEWS.map(view => ({ ...view, actions: [...view.actions] })),
      operations: OPERATION_POLICY_VIEWS
    }),

    employees: async (
      _: unknown,
      args: { search?: string, status?: string, page?: number, max?: number },
      context: GraphQLContext
    ) => await service(context).list(args),

    employee: async (_: unknown, { eId }: { eId: string }, context: GraphQLContext) => {
      requirePermission(context, 'employees', 'read')

      return await service(context).profile(eId)
    },

    employeeSalesAnalytics: async (
      _: unknown,
      { eId, days }: { eId: string, days: number },
      context: GraphQLContext
    ) => {
      requirePermission(context, 'employees', 'read')
      const access = requirePermission(context, 'orders', 'read')

      if (![7, 30, 90].includes(days)) throw new EmployeeError('BAD_USER_INPUT', 'Selecciona un período de 7, 30 o 90 días.')
      const actorId = await service(context).activityActorId(eId)

      if (actorId !== access.userId && !access.isOwner && !hasPermission(access.permissions, 'orders', 'read_all')) {
        throw new EmployeeError('FORBIDDEN', 'Tu rol no puede consultar las ventas de otros empleados.')
      }

      return await employeeSalesAnalytics({
        storeId: access.idStore,
        actorId,
        days,
        timezone: await loadStoreTimezone(access.idStore),
        includeRefunds: access.isOwner || hasPermission(access.permissions, 'refunds', 'read')
      })
    },

    employeeCashSessions: async (
      _: unknown, { eId, page }: { eId: string, page?: number | null }, context: GraphQLContext
    ) => {
      const { access, employeeId } = await employeeCashScope(eId, context)

      if (!employeeId) return { sessions: [], hasMore: false }

      return await employeeCashSessions({ storeId: access.idStore, employeeId }, cashPage(page))
    },

    employeeCashSession: async (
      _: unknown, { eId, sessionId, page }: { eId: string, sessionId: string, page?: number | null }, context: GraphQLContext
    ) => {
      const { access, employeeId } = await employeeCashScope(eId, context)

      if (!employeeId) return null

      return await employeeCashSessionActivity({
        storeId: access.idStore, employeeId, sessionId, viewerId: access.userId, page: cashPage(page),
        includeRefundReasons: access.isOwner || hasPermission(access.permissions, 'refunds', 'read')
      })
    },

    employeeInvitations: async (_: unknown, { eId }: { eId?: string }, context: GraphQLContext) =>
      await service(context).history(eId),

    employeeAccessPreview: async (_: unknown, { token }: { token: string }, context: GraphQLContext) => {
      await throttle('qr-preview:ip', clientIp(context), 60)

      return await redemption.preview(token, globalSessionUser(context), accessDevice(context))
    },

    employeeAccessStatus: async (_: unknown, { codeId }: { codeId: string }, context: GraphQLContext) =>
      await new GetEmployeeAccessQRStatusUseCase(accessAdminDeps(context)).execute(codeId),

    employeeInvitationPreview: async (_: unknown, { token }: { token: string }, context: GraphQLContext) =>
      await acceptance.preview(token, context?.User?.id ?? null)
  },

  Mutation: {
    generateEmployeeAccess: async (_: unknown, { eId }: { eId: string }, context: GraphQLContext) =>
      await new GenerateEmployeeAccessQRUseCase(accessAdminDeps(context)).execute(eId),

    revokeEmployeeAccess: async (_: unknown, { codeId }: { codeId: string }, context: GraphQLContext) =>
      await new RevokeEmployeeAccessQRUseCase(accessAdminDeps(context)).execute(codeId),

    startEmployeeAccessChallenge: async (
      _: unknown,
      { token, claim, channel }: { token: string, claim?: string | null, channel?: 'EMAIL' | 'WHATSAPP' | null },
      context: GraphQLContext
    ) => {
      await throttle('qr-challenge:ip', clientIp(context), 10)
      await throttle('qr-challenge:token', tokenKey(token), 3)

      return await redemption.startChallenge(token, claim, clientIp(context), channel === 'WHATSAPP' ? 'WHATSAPP' : 'EMAIL', accessDevice(context))
    },

    redeemEmployeeAccess: async (
      _: unknown,
      { input }: { input: { token: string, method: 'SESSION' | 'PASSWORD' | 'EMAIL_CODE', password?: string | null, claim?: string | null, code?: string | null } },
      context: GraphQLContext
    ) => {
      await throttle('qr-redeem:ip', clientIp(context), 20)
      await throttle('qr-redeem:token', tokenKey(input?.token), 8)

      const proof = input.method === 'PASSWORD'
        ? { method: 'PASSWORD' as const, password: String(input.password ?? '') }
        : input.method === 'EMAIL_CODE'
          ? { method: 'EMAIL_CODE' as const, claim: String(input.claim ?? ''), code: String(input.code ?? '') }
          : { method: 'SESSION' as const }
      const result = await redemption.execute(input.token, proof, { sessionUserId: globalSessionUser(context), ip: clientIp(context), device: accessDevice(context) })

      // A temporary session never rides on a previous refresh cookie of this
      // device (it could belong to another person on a shared POS).
      if (context.res) clearRefreshCookie(context.res)

      return result
    },

    requestPasswordSetupLink: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const userId = context.User!.id

      await throttle('password-setup:user', userId, 3, 60)
      const account = await AuthCollaborators.accountRepository.findById(userId)
      const sent = account && isEmailConfigured()
        ? await AuthServices.requestPasswordReset.deliver(account.email, null, clientIp(context)).catch(() => false)
        : false

      return sent && account
        ? { success: true, message: `Te enviamos un enlace a ${maskEmail(account.email)} para crear o cambiar tu contraseña.` }
        : { success: false, message: 'No pudimos enviar el correo. Crea o cambia tu contraseña en Configuración → Mi perfil.' }
    },

    inviteEmployee: async (_: unknown, { input }: { input: InviteEmployeeInput }, context: GraphQLContext) => {
      const result = await service(context).invite(input)

      return {
        success: true,
        message: result.delivery.status === 'SENT'
          ? 'Invitación enviada.'
          : result.delivery.status === 'REVOKED'
            ? 'La invitación fue reemplazada o revocada mientras se enviaba. Revisa el estado del empleado.'
            : result.delivery.status === 'ACCEPTED'
              ? 'El empleado ya aceptó la invitación.'
              : 'El empleado fue creado, pero la invitación no pudo enviarse. Comparte el enlace o reintenta.',
        eId: result.eId,
        delivery: result.delivery
      }
    },

    resendEmployeeInvitation: async (
      _: unknown,
      { eId, channel, sender, phone }: { eId: string, channel: InvitationChannel, sender?: InvitationSender, phone?: string | null },
      context: GraphQLContext
    ) => await service(context).resend(eId, channel, sender, phone),

    revokeEmployeeInvitation: async (_: unknown, { eId }: { eId: string }, context: GraphQLContext) => {
      await service(context).revokeInvitation(eId)

      return affected(1)
    },

    updateEmployeeRole: async (_: unknown, { eId, idRole }: { eId: string, idRole: string }, context: GraphQLContext) =>
      await service(context).updateRole(eId, idRole),

    suspendEmployees: async (_: unknown, { eIds }: { eIds: string[] }, context: GraphQLContext) =>
      affected(await service(context).setStatus(eIds, EmployeeStatus.SUSPENDED)),

    reactivateEmployees: async (_: unknown, { eIds }: { eIds: string[] }, context: GraphQLContext) =>
      affected(await service(context).setStatus(eIds, EmployeeStatus.ACTIVE)),

    removeEmployees: async (_: unknown, { eIds }: { eIds: string[] }, context: GraphQLContext) =>
      affected(await service(context).remove(eIds)),

    unlockEmployeeAccess: async (_: unknown, { eId }: { eId: string }, context: GraphQLContext) =>
      affected(await service(context).unlockAccess(eId)),

    acceptEmployeeInvitation: async (
      _: unknown,
      { token, password, name }: { token: string, password?: string | null, name?: string },
      context: GraphQLContext
    ) => {
      // Password checks behind a public mutation: throttle per IP.
      const limit = await authRateLimiter.consume(`accept:ip:${String(context?.req?.ip ?? 'unknown')}`, 20, 15 * 60_000)

      if (!limit.allowed) {
        throw new EmployeeError('BAD_USER_INPUT', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.')
      }

      return await acceptance.accept(token, { password, name }, context?.User?.id ?? null)
    },

    transferStoreOwnership: async (
      _: unknown,
      { input }: { input: TransferOwnershipInput },
      context: GraphQLContext
    ) => {
      const access = context.access ?? await loadAccess(context)

      if (!access?.isOwner) {
        throw new EmployeeError('FORBIDDEN', 'Solo el propietario puede transferir el comercio.')
      }
      // It verifies the owner's password: same budget as a login.
      await throttle('ownership:user', access.userId, 5)

      return await new StoreOwnershipService({
        access,
        proveOwner: async (userId, proof) => {
          const account = await AuthCollaborators.accountRepository.findById(userId)

          if (!account) throw new Error('account not found')
          await AuthServices.accountLinks.proveAccount(account, proof)
        },
        events: pubsubAccessEvents(context.pubsub),
        audit: AuthCollaborators.audit
      }).transfer(input)
    },

    acceptMyInvitation: async (
      _: unknown,
      { idStore, eId }: { idStore: string, eId: string },
      context: GraphQLContext
    ) => await acceptance.acceptForAccount(context.User?.id ?? null, idStore, eId)
  }
}
