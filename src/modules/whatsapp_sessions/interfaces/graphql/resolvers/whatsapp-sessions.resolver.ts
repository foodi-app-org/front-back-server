import { requirePermission } from '../../../../../shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { WhatsappContactImportService } from '../../../application/whatsapp-contact-import.service'
import { WhatsappRecipientsService, type WhatsappRecipientSource } from '../../../application/whatsapp-recipients.service'
import { WhatsappSessionsService } from '../../../application/whatsapp-sessions.service'
import { sequelizeClientDirectory } from '../../../infrastructure/clients/sequelize-client-directory'
import { getWhatsappGateway } from '../../../infrastructure/gateway'
import { readImageUpload } from '../../../infrastructure/upload/read-image-upload'
import type { WhatsappSessionScope } from '../../../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'

/** The policy layer already guaranteed membership (MEMBER policy). */
const service = (context: GraphQLContext): WhatsappSessionsService => {
  if (!context.access) requirePermission(context, 'whatsapp', 'read')
  return new WhatsappSessionsService(context.access!, getWhatsappGateway())
}

const contactImport = (context: GraphQLContext): WhatsappContactImportService => {
  const sessions = service(context)
  return new WhatsappContactImportService(context.access!, getWhatsappGateway(), sequelizeClientDirectory, sessions)
}

const recipients = (context: GraphQLContext): WhatsappRecipientsService =>
  new WhatsappRecipientsService(context.access!, getWhatsappGateway(), sequelizeClientDirectory, service(context))

export const whatsappSessionsResolvers = {
  Query: {
    whatsappSenders: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await service(context).listSenders(),
    whatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).get(id),
    storeWhatsappContacts: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await contactImport(context).contacts(),
    whatsappRecipients: async (_: unknown, args: { source: WhatsappRecipientSource, search?: string | null, limit?: number | null }, context: GraphQLContext) =>
      await recipients(context).search(args.source, args.search ?? '', args.limit ?? undefined)
  },
  Mutation: {
    linkWhatsappSession: async (_: unknown, { scope }: { scope: WhatsappSessionScope }, context: GraphQLContext) =>
      await service(context).link(scope),
    disconnectWhatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).disconnect(id),
    cancelWhatsappLink: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).cancelLink(id),
    reconnectWhatsappSession: async (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      await service(context).reconnect(id),
    sendStoreWhatsappMessage: async (_: unknown, { phone, message, image }: { phone: string, message: string, image?: unknown }, context: GraphQLContext) =>
      await service(context).sendStoreMessage(phone, message, image ? await readImageUpload(image) : null),
    sendStoreWhatsappCampaign: async (_: unknown, { phones, message, name, image }: { phones: string[], message: string, name?: string | null, image?: unknown }, context: GraphQLContext) =>
      await service(context).sendStoreCampaign(phones, message, name, image ? await readImageUpload(image) : null),
    importStoreWhatsappContacts: async (_: unknown, { phones }: { phones: string[] }, context: GraphQLContext) =>
      await contactImport(context).importContacts(phones)
  }
}
