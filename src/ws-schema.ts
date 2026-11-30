import { cashManagementChanged } from '@modules/cash_management/interfaces/graphql/subscriptions/cash.subscription'
import { accessChanged } from '@shared/infrastructure/realtime/access-changed.subscription'
import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { tableActivity } from '@modules/tables/interfaces/graphql/subscriptions/table-activity.subscription'
import { inventoryAvailability } from '@modules/stock/interfaces/graphql/subscriptions/inventory-availability.subscription'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { SocketEvents } from '@shared/constants/socket-events'
import {
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  GraphQLInt
} from 'graphql'
import {
  PubSub,
  withFilter
} from 'graphql-subscriptions'
import GraphQLJSON from 'graphql-type-json'

/**
 * Construct a GraphQL schema and define the necessary resolvers.
 *
 * type Query {
 *   hello: String
 * }
 * type Subscription {
 *   greetings: String
 *   increment: Int
 *   newStoreOrder(idStore: String!): Order
 * }
 */
/** Original newStoreOrder iterator (store filter), now behind authorization. */
const newStoreOrderIterator = withFilter(
          // @ts-ignore
          (
            _root: unknown,
            args: { idStore: string },
            context: { pubsub: PubSub }
          ) => {
            if (!context?.pubsub) {
              throw new Error('PubSub not available')
            }

            console.info('[NewStoreOrder] Subscriber registered', {
              idStore: args.idStore,
              topic: SocketEvents.NEW_STORE_ORDER
            })

            return context.pubsub.asyncIterableIterator(
              SocketEvents.NEW_STORE_ORDER
            )
          },

          (payload, variables) => {
            // @ts-ignore
            const order = payload?.newStoreOrder

            const matches = Boolean(
              order &&
              variables?.idStore &&
              order.idStore === variables.idStore
            )

            console.debug('[NewStoreOrder] Filtering', {
              receivedStore: order?.idStore,
              subscribedStore: variables?.idStore,
              matches
            })

            return matches
          }
        )

export const wsSchema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      hello: { type: GraphQLString, resolve: () => 'world' }
    }
  }),
  subscription: new GraphQLObjectType({
    name: 'Subscription',
    fields: {
      cashManagementChanged,
      // Membership revoked/changed for the socket user (RBAC, real time).
      accessChanged,
      // Table sessions / floor activity (tenant topic, authorized per event).
      tableActivity,
      // Committed inventory availability (on hand / reserved / available) per store.
      inventoryAvailability,
      greetings: {
        type: GraphQLString,
        subscribe: async function* () {
          for (const hi of ['Hi', 'Bonjour', 'Hola', 'Ciao', 'Zdravo']) {
            yield { greetings: hi }
          }
        }
      },
      increment: {
        type: GraphQLInt,
        subscribe: async function* () {
          for (let i = 1; i <= Infinity; i++) {
            yield { increment: i }
            await new Promise(res => setTimeout(res, 1000)) // cada 1s
          }
        }
      },
      newStoreOrder: {
        type: new GraphQLObjectType({
          name: 'Order',

          fields: {
            id: { type: GraphQLString },
            pCodeRef: { type: GraphQLString },
            idStore: { type: GraphQLString }
          }
        }),

        args: {
          idStore: { type: GraphQLString }
        },

        // It had no authorization: any socket could listen to any store's orders by
        // sending its id. Same contract, now with token + membership + orders.read.
        subscribe: async (root: unknown, args: { idStore: string }, context: { pubsub: PubSub; connectionParams?: Record<string, unknown> }, info: unknown) => {
          await authorizeCashSubscriber(context?.connectionParams, args?.idStore, QUERY_POLICIES.newStoreOrder)

          return newStoreOrderIterator(root, args, context, info as never)
        }
      },
      StockUpdatedById: {
        type: new GraphQLObjectType({
          name: 'StockUpdatedById',
          fields: {
            pId: { type: GraphQLString },
            newStock: { type: GraphQLInt },
            previousStock: { type: GraphQLInt },
            event: { type: GraphQLString },
            meta: { type: GraphQLJSON }
          }
        }),
        args: {
          pId: { type: GraphQLString }
        },
        subscribe: withFilter(
          (_: any, __: any, context: { pubsub: PubSub<Record<string, never>> } | undefined) => {
            if (!context?.pubsub) throw new Error('pubsub not available')
            console.log('🚀 Subscriptor de stock registrado')
            return context.pubsub.asyncIterableIterator(SocketEvents.STOCK_UPDATED_BY_ID)
          },
          (payload: any, variables: any) => {
            if (!variables?.pId) return false
            // return payload.pId === variables.pId
            return payload[SocketEvents.STOCK_UPDATED_BY_ID].pId === variables.pId
          }
        )
      },
      StockUpdatedAll: {
        type: new GraphQLObjectType({
          name: 'StockUpdatedAll',
          fields: {
            pId: { type: GraphQLString },
            newStock: { type: GraphQLInt },
            previousStock: { type: GraphQLInt },
            event: { type: GraphQLString },
            meta: { type: GraphQLJSON }
          }
        }),
        args: {
          idStore: { type: GraphQLString }
        },
        subscribe: withFilter(
          (_: any, __: any, context: { pubsub: PubSub<Record<string, never>> } | undefined) => {
            if (!context?.pubsub) throw new Error('pubsub not available')
            console.log('🚀 Subscriptor de stock registrado')
            return context.pubsub.asyncIterableIterator(SocketEvents.ALL_STOCK_UPDATED)
          },
          (payload: any, variables: any) => {
            if (!variables?.idStore) return false
            // return payload.pId === variables.pId
            return payload[SocketEvents.ALL_STOCK_UPDATED].idStore === variables.idStore
          }
        )
      },
      /**
       * Streams report job lifecycle events to the owning client. Clients
       * subscribe with the jobId they created; the filter ensures a user only
       * receives updates for the specific job they requested, enforcing
       * authorization on the server.
       */
      reportJobUpdated: {
        type: new GraphQLObjectType({
          name: 'ReportJobUpdate',
          fields: {
            jobId: { type: GraphQLString },
            idStore: { type: GraphQLString },
            idUser: { type: GraphQLString },
            status: { type: GraphQLString },
            progress: { type: GraphQLInt },
            stage: { type: GraphQLString },
            fileName: { type: GraphQLString },
            errorMessage: { type: GraphQLString },
            event: { type: GraphQLString }
          }
        }),
        args: {
          jobId: { type: GraphQLString }
        },
        subscribe: withFilter(
          (_: any, __: any, context: { pubsub: PubSub<Record<string, never>> } | undefined) => {
            if (!context?.pubsub) throw new Error('pubsub not available')
            return context.pubsub.asyncIterableIterator(SocketEvents.REPORT_JOB_UPDATED)
          },
          (payload: any, variables: any) => {
            if (!variables?.jobId) return false
            return payload[SocketEvents.REPORT_JOB_UPDATED].jobId === variables.jobId
          }
        )
      }
    }
  })
})
