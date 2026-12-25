import { GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import type { PubSub } from 'graphql-subscriptions'

import { type OrderNotificationsChange, orderNotificationsStream } from '../../../infrastructure/realtime/order-notifications-events'

interface Context { pubsub: PubSub, connectionParams?: Record<string, unknown> }
type Payload = { orderNotificationsChanged: OrderNotificationsChange }

const text = { type: new GraphQLNonNull(GraphQLString) }
const eventType = new GraphQLObjectType({
  name: 'OrderNotificationsChangedEvent',
  fields: { eventId: text, eventType: text, storeId: text, pCodeRefs: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))) } }
})

/** Avisos de UN comercio: se autoriza al suscribirse y de nuevo en cada evento. */
export const orderNotificationsChanged = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: text },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<Payload>> => {
    const policy = QUERY_POLICIES.orderNotificationsChanged

    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    const source = await orderNotificationsStream(ctx.pubsub, args.storeId)
    const iterator: AsyncIterableIterator<Payload> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()

          if (result.done === true) return { done: true, value: undefined }
          await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)

          return { done: false, value: { orderNotificationsChanged: result.value } }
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
