import { GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import { authorizeCashSubscriber, authorizeSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import type { PubSub } from 'graphql-subscriptions'

import {
 type PendingSalesActivity,pendingSalesStream, redactPendingSalesEvent
} from '../../../infrastructure/realtime/pending-sales-activity'

interface Context { pubsub: PubSub, connectionParams?: Record<string, unknown> }

const eventType = new GraphQLObjectType({
  name: 'PendingSalesActivityEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    /** READY (resincronizar al (re)conectar) o el cambio: SAVED, CLAIMED, CANCELLED... */
    eventType: { type: new GraphQLNonNull(GraphQLString) },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    pendingSaleId: { type: GraphQLString },
    ticket: { type: GraphQLString },
    actorId: { type: GraphQLString },
    occurredAt: { type: new GraphQLNonNull(GraphQLString) }
  }
})

/**
 * Cambios en la lista de espera de UNA tienda, con el mismo modelo de
 * seguridad que caja y mesas: se autoriza al suscribirse Y en cada evento
 * (un empleado revocado deja de recibir en el siguiente).
 */
export const pendingSalesActivity = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<{ pendingSalesActivity: PendingSalesActivity }>> => {
    const policy = QUERY_POLICIES.pendingSalesActivity

    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    const source = await pendingSalesStream(ctx.pubsub, args.storeId)
    const iterator: AsyncIterableIterator<{ pendingSalesActivity: PendingSalesActivity }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()

          if (result.done === true) return { done: true, value: undefined }
          const { userId, access } = await authorizeSubscriber(ctx.connectionParams, args.storeId, policy)
          // Visibility policy, re-evaluated per event (revoked read_all applies immediately): an OWN
          // subscriber gets a bare invalidation for other employees' orders (no id, ticket or actor).
          const scope = visibilityScope(access, args.storeId, 'orders')

          return { done: false, value: { pendingSalesActivity: redactPendingSalesEvent(result.value, scope, userId) } }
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
