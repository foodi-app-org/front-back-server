import { GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import { authorizeCashSubscriber, authorizeSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import type { PubSub } from 'graphql-subscriptions'

import {
 createTabLookupMemo, type DeliveredTableActivity,tableActivityStream, visibleTableEvent
} from '../../../infrastructure/realtime/table-activity'
import { SequelizeTableSessionRepository } from '../../../infrastructure/repositories/sequelize-table-session.repository'

/** Shared by all subscribers: one PK read per event, not per event × device. */
const findTab = createTabLookupMemo(async (storeId, sessionId) =>
  await new SequelizeTableSessionRepository(storeId).read(async tx => await tx.findSession(sessionId)))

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
 * employee stops receiving on the next event). OWN subscribers get other employees' tabs redacted.
 */
export const tableActivity = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<{ tableActivity: DeliveredTableActivity }>> => {
    const policy = QUERY_POLICIES.tableActivity

    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    const source = await tableActivityStream(ctx.pubsub, args.storeId)
    const iterator: AsyncIterableIterator<{ tableActivity: DeliveredTableActivity }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()

          if (result.done) return { done: true, value: undefined }
          // Visibility policy, re-evaluated per event (revoked read_all applies immediately), with the
          // membership the authorization already loaded. Whether an OWN subscriber handles the tab is
          // read now (memoized per event), so a reassignment applies at once.
          const { userId, access } = await authorizeSubscriber(ctx.connectionParams, args.storeId, policy)
          const scope = visibilityScope(access, args.storeId, 'tables')
          const event = result.value
          const value = await visibleTableEvent(event, { scope, userId }, async sessionId => await findTab(args.storeId, event.eventId, sessionId))

          return { done: false, value: { tableActivity: value } }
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
