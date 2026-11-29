import { requirePermission } from '../../../../../shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { WhatsappSessionsService } from '../../../application/whatsapp-sessions.service'
import { getWhatsappGateway } from '../../../infrastructure/gateway'
import type { WhatsappSessionScope } from '../../../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'

/** The policy layer already guaranteed membership (MEMBER policy). */
const service = (context: GraphQLContext): WhatsappSessionsService => {
  if (!context.access) requirePermission(context, 'whatsapp', 'read')
  return new WhatsappSessionsService(context.access!, getWhatsappGateway())
}

export const whatsappSessionsResolvers = {
  Query: {
    whatsappSenders: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await service(context).listSenders(),
    whatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).get(id)
  },
  Mutation: {
    linkWhatsappSession: async (_: unknown, { scope }: { scope: WhatsappSessionScope }, context: GraphQLContext) =>
      await service(context).link(scope),
    disconnectWhatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).disconnect(id),
    reconnectWhatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).reconnect(id)
  }
}
