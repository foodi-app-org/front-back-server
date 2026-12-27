import { cashManagementChanged } from '@modules/cash_management/interfaces/graphql/subscriptions/cash.subscription'
import { accessChanged } from '@shared/infrastructure/realtime/access-changed.subscription'
import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { tableActivity } from '@modules/tables/interfaces/graphql/subscriptions/table-activity.subscription'
import { pendingSalesActivity } from '@modules/pending_sales/interfaces/graphql/subscriptions/pending-sales-activity.subscription'
import { inventoryAvailability } from '@modules/stock/interfaces/graphql/subscriptions/inventory-availability.subscription'
import { productImportProgress } from '@modules/product_imports/interfaces/graphql/subscriptions/product-import-progress.subscription'
import { supplierImportProgress } from '@modules/supplier_imports/interfaces/graphql/subscriptions/supplier-import-progress.subscription'
import { devicePaired } from '@modules/device_pairing/infrastructure/realtime/device-paired'
import { employeeSignedIn } from '@modules/device_pairing/infrastructure/realtime/employee-sign-in'
import { orderNotificationsChanged } from '@modules/order_notifications/interfaces/graphql/subscriptions/order-notifications-changed.subscription'
import { whatsappSessionChanged } from '@modules/whatsapp_sessions/interfaces/graphql/subscriptions/whatsapp-session-changed.subscription'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { enforcePolicy } from '@shared/infrastructure/authorization/authorize'
import { LogWarning } from '@shared/utils/logger.utils'
import type { GraphQLContext } from '@shared/types/context'
import { SocketEvents } from '@shared/constants/socket-events'
import {
  GraphQLError,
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

type SocketContext = { pubsub: PubSub; connectionParams?: Record<string, unknown> }

/** Tenant the socket authenticated for (connectionParams.restaurant); '' when absent. */
const socketStore = (context: SocketContext | undefined): string =>
  typeof context?.connectionParams?.restaurant === 'string' ? context.connectionParams.restaurant : ''

/**
 * RT-06-01: the full check (JWT, session version, membership, policy) runs once in `subscribe`. The
 * socket keeps its connect-time token (15 min TTL), so per event only the membership + permission of
 * that user in that store is re-checked, cached briefly: a revoked member stops receiving within
 * MEMBERSHIP_TTL_MS without dropping every event once the token expires.
 */
const MEMBERSHIP_TTL_MS = 30_000
const membershipCache = new Map<string, { allowed: boolean; at: number }>()
const stillAuthorized = async (userId: string, idStore: string, policy: (typeof QUERY_POLICIES)[string]): Promise<boolean> => {
  const key = `${userId}\u0000${idStore}\u0000${JSON.stringify(policy)}`
  const cached = membershipCache.get(key)
  if (cached && Date.now() - cached.at < MEMBERSHIP_TTL_MS) return cached.allowed
  try {
    await enforcePolicy(policy, { User: { id: userId }, restaurant: idStore } as GraphQLContext)
    membershipCache.set(key, { allowed: true, at: Date.now() })
    return true
  } catch (error) {
    if (error instanceof GraphQLError) {
      membershipCache.set(key, { allowed: false, at: Date.now() })
      return false
    }
    // Infrastructure failure (not a denial): drop this event, do not cache, and leave a trace.
    LogWarning(`[ws] evento descartado: no se pudo verificar el acceso de ${userId} en ${idStore}: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

const STOCK_POLICY = QUERY_POLICIES.inventoryAvailability
const REPORT_JOB_POLICY = QUERY_POLICIES.downloadReport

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
      // POS waitlist changes (tenant topic, authorized per event).
      pendingSalesActivity,
      // Committed inventory availability (on hand / reserved / available) per store.
      inventoryAvailability,
      // Progress of one product import job of the socket tenant (authorized per event).
      productImportProgress,
      supplierImportProgress,
      // WhatsApp session status/QR invalidations per store (authorized per event, no QR in the payload).
      whatsappSessionChanged,
      // Order notices and their settings per store (invalidations, authorized per event).
      orderNotificationsChanged,
      // Employees of the store signing in (employees:read).
      employeeSignedIn,
      // Pairing codes of the store redeemed (settings:read).
      devicePaired,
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
        // RT-06-01: authenticated socket, only its own store's events (it had no authorization).
        subscribe: async (root: unknown, args: { pId?: string }, context: SocketContext, info: unknown) => {
          const idStore = socketStore(context)
          const userId = await authorizeCashSubscriber(context?.connectionParams, idStore, STOCK_POLICY)

          return withFilter(
            (_: unknown, __: unknown, ctx: SocketContext | undefined) => {
              if (!ctx?.pubsub) throw new Error('pubsub not available')
              return ctx.pubsub.asyncIterableIterator(SocketEvents.STOCK_UPDATED_BY_ID)
            },
            async (payload: any, variables: any) => {
              const event = payload?.[SocketEvents.STOCK_UPDATED_BY_ID]
              if (!variables?.pId || !event || event.pId !== variables.pId || event.idStore !== idStore) return false
              return await stillAuthorized(userId, idStore, STOCK_POLICY)
            }
          )(root, args, context, info as never)
        }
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
        // RT-06-01: token + membership in idStore (must match the socket tenant), re-checked per event.
        subscribe: async (root: unknown, args: { idStore?: string }, context: SocketContext, info: unknown) => {
          const userId = await authorizeCashSubscriber(context?.connectionParams, String(args?.idStore ?? ''), STOCK_POLICY)

          return withFilter(
            (_: unknown, __: unknown, ctx: SocketContext | undefined) => {
              if (!ctx?.pubsub) throw new Error('pubsub not available')
              return ctx.pubsub.asyncIterableIterator(SocketEvents.ALL_STOCK_UPDATED)
            },
            async (payload: any, variables: any) => {
              const event = payload?.[SocketEvents.ALL_STOCK_UPDATED]
              if (!variables?.idStore || !event || event.idStore !== variables.idStore) return false
              return await stillAuthorized(userId, variables.idStore, STOCK_POLICY)
            }
          )(root, args, context, info as never)
        }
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
        // RT-06-01: the filter only compared jobId; now token + reports.export in the socket tenant,
        // and only the subscriber's own jobs of that tenant (re-checked per event).
        subscribe: async (root: unknown, args: { jobId?: string }, context: SocketContext, info: unknown) => {
          const idStore = socketStore(context)
          const userId = await authorizeCashSubscriber(context?.connectionParams, idStore, REPORT_JOB_POLICY)

          return withFilter(
            (_: unknown, __: unknown, ctx: SocketContext | undefined) => {
              if (!ctx?.pubsub) throw new Error('pubsub not available')
              return ctx.pubsub.asyncIterableIterator(SocketEvents.REPORT_JOB_UPDATED)
            },
            async (payload: any, variables: any) => {
              const event = payload?.[SocketEvents.REPORT_JOB_UPDATED]
              if (!variables?.jobId || !event || event.jobId !== variables.jobId || event.idStore !== idStore || event.idUser !== userId) return false
              return await stillAuthorized(userId, idStore, REPORT_JOB_POLICY)
            }
          )(root, args, context, info as never)
        }
      }
    }
  })
})
