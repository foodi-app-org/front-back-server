import { GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import { authorizeCashSubscriber, authorizeSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import type { PubSub } from 'graphql-subscriptions'

import { rememberStoreWhatsappSessions } from '../../../application/whatsapp-sessions.service'
import {
  type WhatsappSessionChange,
  type WhatsappSessionChangeEnvelope,
  whatsappSessionStream
} from '../../../infrastructure/realtime/whatsapp-session-events'

interface Context { pubsub: PubSub, connectionParams?: Record<string, unknown> }

const incomingMessageType = new GraphQLObjectType({
  name: 'WhatsappIncomingMessage',
  fields: {
    id: { type: new GraphQLNonNull(GraphQLString) },
    phone: { type: GraphQLString },
    senderName: { type: GraphQLString },
    text: { type: new GraphQLNonNull(GraphQLString) },
    media: { type: GraphQLString },
    receivedAt: { type: new GraphQLNonNull(GraphQLString) },
    saleCode: { type: GraphQLString }
  }
})
const eventType = new GraphQLObjectType({
  name: 'WhatsappSessionChangedEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    /** READY (resincronizar: al suscribir, al reconectar o al perder el servicio) | STATUS_CHANGED | QR_UPDATED | QR_INVALIDATED | MESSAGE_ACTIVITY | MESSAGE_RECEIVED | MESSAGE_SENT */
    eventType: { type: new GraphQLNonNull(GraphQLString) },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    sessionId: { type: GraphQLString },
    scope: { type: GraphQLString },
    phase: { type: GraphQLString },
    status: { type: GraphQLString },
    qrGeneration: { type: GraphQLInt },
    sequence: { type: GraphQLInt },
    generation: { type: GraphQLInt },
    occurredAt: { type: new GraphQLNonNull(GraphQLString) },
    /** Solo en MESSAGE_RECEIVED y solo para quien administra la sesión. */
    message: { type: incomingMessageType }
  }
})

/** Personal sessions only reach their owner; the store session needs whatsapp:read. */
export const canReceive = (
  event: WhatsappSessionChangeEnvelope,
  userId: string,
  permissions: Parameters<typeof hasPermission>[0]
): boolean => {
  if (event.eventType === 'READY') return true
  if (event.scope === 'USER') return event.ownerUserId === userId
  // Who wrote and what: personal data, only for whoever manages the store's WhatsApp.
  if (event.eventType === 'MESSAGE_RECEIVED' || event.eventType === 'MESSAGE_SENT') return hasPermission(permissions, 'whatsapp', 'update')

  return hasPermission(permissions, 'whatsapp', 'read')
}

const strip = ({ ownerUserId: _owner, ...change }: WhatsappSessionChangeEnvelope): WhatsappSessionChange => change

/**
 * Changes of the WhatsApp sessions of ONE store (invalidations without QR or
 * phone). Authorized on subscribe and again on every event: a revoked
 * employee stops receiving on the next event.
 */
export const whatsappSessionChanged = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<{ whatsappSessionChanged: WhatsappSessionChange }>> => {
    const policy = QUERY_POLICIES.whatsappSessionChanged

    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    // Without it, events of this store are dropped until a session is read (e.g. after a restart).
    await rememberStoreWhatsappSessions(args.storeId)
    const source = await whatsappSessionStream(ctx.pubsub, args.storeId)
    const iterator: AsyncIterableIterator<{ whatsappSessionChanged: WhatsappSessionChange }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          for (;;) {
            const result = await source.next()

            if (result.done === true) return { done: true, value: undefined }
            const { userId, access } = await authorizeSubscriber(ctx.connectionParams, args.storeId, policy)

            if (!canReceive(result.value, userId, access?.permissions ?? {})) continue

            return { done: false, value: { whatsappSessionChanged: strip(result.value) } }
          }
        } catch (error) {
          await source.return?.()
          throw error
        }
      },
      async return () { await source.return?.()

 return { done: true, value: undefined } },
      async throw (error?: unknown) { await source.return?.(); throw error }
    }

    return iterator
  }
}
