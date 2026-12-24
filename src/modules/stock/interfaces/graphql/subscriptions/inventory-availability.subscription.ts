import { randomUUID } from 'node:crypto'

import { GraphQLBoolean, GraphQLFloat, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import type { PubSub } from 'graphql-subscriptions'

import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'

import { type InventoryAvailabilityPayload, inventoryTopic } from '../../../infrastructure/outbox/inventory-outbox.relay'

interface Context { pubsub: PubSub; connectionParams?: Record<string, unknown> }

type Signal = Omit<InventoryAvailabilityPayload, 'kind'> & { kind: 'READY' | 'CHANGE' | 'REMOVED' | 'UPDATED' }

const unitType = new GraphQLObjectType({
  name: 'InventoryUnitAvailability',
  fields: {
    unitType: { type: new GraphQLNonNull(GraphQLString) },
    unitId: { type: new GraphQLNonNull(GraphQLString) },
    onHand: { type: new GraphQLNonNull(GraphQLInt) },
    reserved: { type: new GraphQLNonNull(GraphQLInt) },
    available: { type: new GraphQLNonNull(GraphQLInt) },
    shortage: { type: new GraphQLNonNull(GraphQLInt) },
    managed: { type: new GraphQLNonNull(GraphQLBoolean) },
    /** Parte de `reserved` apartada por daño o vencimiento. Ausente en REMOVED y UPDATED. */
    blocked: { type: GraphQLInt },
    /** Unidades del producto en cuentas abiertas y pedidos en espera. Solo productos, en CHANGE. */
    openOrders: { type: GraphQLInt }
  }
})

const eventType = new GraphQLObjectType({
  name: 'InventoryAvailabilityEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    /** READY (resync after (re)connection), CHANGE, REMOVED (units deleted from the catalog) or UPDATED (catalog data changed: refetch). */
    kind: { type: new GraphQLNonNull(GraphQLString) },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    version: { type: new GraphQLNonNull(GraphQLFloat) },
    units: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(unitType))) }
  }
})

/**
 * Committed availability changes of ONE store (only the affected units), with the
 * cash stream's security: token, session version, membership and permission,
 * checked when subscribing and again for every event.
 */
export const inventoryAvailability = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: Context): Promise<AsyncIterableIterator<{ inventoryAvailability: Signal }>> => {
    const policy = QUERY_POLICIES.inventoryAvailability
    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)
    const source = await storeEventStream<Signal>(ctx.pubsub, inventoryTopic(args.storeId),
      event => event?.storeId === args.storeId,
      () => ({ eventId: randomUUID(), kind: 'READY', storeId: args.storeId, version: Date.now(), units: [] }))

    const iterator: AsyncIterableIterator<{ inventoryAvailability: Signal }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()
          if (result.done) return { done: true, value: undefined }
          await authorizeCashSubscriber(ctx.connectionParams, args.storeId, policy)

          return { done: false, value: { inventoryAvailability: { ...result.value, kind: result.value.kind ?? 'CHANGE' } } }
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
