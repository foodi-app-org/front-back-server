import { GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import type { PubSub } from 'graphql-subscriptions'

import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'

import { tableActivityStream, type TableActivitySignal } from '../../../infrastructure/realtime/table-activity'

interface Context { pubsub: PubSub; connectionParams?: Record<string, unknown> }

const eventType = new GraphQLObjectType({
  name: 'TableActivityEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    /** READY (resync after (re)connection) or a TABLE_* event type. */
    eventType: { type: new GraphQLNonNull(GraphQLString) },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    tableId: { type: GraphQLString },
    sessionId: { type: GraphQLString },
    saleId: { type: GraphQLString },
    version: { type: GraphQLInt },
    occurredAt: { type: new GraphQLNonNull(GraphQLString) },
    actorId: { type: GraphQLString }
  }
})

/**
 * Realtime table activity of ONE store, with the cash stream's security model:
 * token + session version + temporary-session binding + membership and
 * `tables.read`, checked when subscribing AND again for every event (a revoked
 * employee stops receiving on the next event).
 */
export const tableActivity = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<{ tableActivity: TableActivitySignal }>> => {
    const policy = QUERY_POLICIES.tableActivity
    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    const source = await tableActivityStream(ctx.pubsub, args.storeId)

    const iterator: AsyncIterableIterator<{ tableActivity: TableActivitySignal }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()
          if (result.done) return { done: true, value: undefined }
          await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)

          return { done: false, value: { tableActivity: result.value } }
        } catch (error) {
          await source.return?.()
          throw error
        }
      },
      async return () { await source.return?.(); return { done: true, value: undefined } },
      async throw (error?: unknown) { await source.return?.(); throw error }
    }

    return iterator
  }
}
