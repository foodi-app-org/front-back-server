import { BcryptEncrypterService } from '../../../../auth/infrastructure/services/encrypter.service'
import { listUserStores } from '../../../../../shared/infrastructure/authorization/access-resolver'
import { loadAccess, requirePermission } from '../../../../../shared/infrastructure/authorization/authorize'
import { MUTATION_POLICIES, QUERY_POLICIES, type OperationPolicy } from '../../../../../shared/infrastructure/authorization/operation-policies'
import { ACTION_LABELS, PERMISSION_ACTIONS, PERMISSION_VIEWS } from '../../../../../shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { WhatsappSessionsService } from '../../../../whatsapp_sessions/application/whatsapp-sessions.service'
import { getWhatsappGateway } from '../../../../whatsapp_sessions/infrastructure/gateway'
import { EmployeesService, type InvitationSender, type InviteEmployeeInput } from '../../../application/employees.service'
import { InvitationAcceptanceService } from '../../../application/invitation-acceptance.service'
import type { EmailSenderPort } from '../../../domain/ports/invitation-delivery.port'
import { LegacyEmailSender } from '../../../infrastructure/delivery/legacy-email.sender'
import { EmployeeStatus, type InvitationChannel } from '../../../infrastructure/db/sequelize/models/sequelize-employee.model'

let emailSender: EmailSenderPort = new LegacyEmailSender()

/** Test seam for the email transport. */
export const setInvitationEmailSender = (sender: EmailSenderPort): void => {
  emailSender = sender
}

const acceptance = new InvitationAcceptanceService(new BcryptEncrypterService())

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
    email: emailSender
  })
}

const affected = (affectedCount: number) => ({ success: true, affectedCount })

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

    employeeInvitations: async (_: unknown, { eId }: { eId?: string }, context: GraphQLContext) =>
      await service(context).history(eId),

    employeeInvitationPreview: async (_: unknown, { token }: { token: string }, context: GraphQLContext) =>
      await acceptance.preview(token, context?.User?.id ?? null)
  },

  Mutation: {
    inviteEmployee: async (_: unknown, { input }: { input: InviteEmployeeInput }, context: GraphQLContext) => {
      const result = await service(context).invite(input)
      return {
        success: true,
        message: result.delivery.status === 'SENT'
          ? 'Invitación enviada.'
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

    acceptEmployeeInvitation: async (
      _: unknown,
      { token, password, name }: { token: string, password?: string | null, name?: string },
      context: GraphQLContext
    ) => await acceptance.accept(token, { password, name }, context?.User?.id ?? null)
  }
}
