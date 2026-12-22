import { randomUUID } from 'node:crypto'

import { GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import type { PubSub } from 'graphql-subscriptions'

import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { DomainEvent, DomainSubscriber } from '@shared/domain/EventBus'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'

export const EMPLOYEE_SIGNED_IN_EVENT = 'device_pairing.employee_signed_in'

/** An employee (not the owner) of `storeId` signed in, and from which device. */
export interface EmployeeSignIn {
  eventId: string
  /** SIGNED_IN, or READY (sent once on (re)subscription: clients ignore it). */
  kind: 'SIGNED_IN' | 'READY'
  /** SIGN_IN: signed in to this store; SWITCH: moved to it from another store of the same account. */
  via: 'SIGN_IN' | 'SWITCH' | null
  storeId: string
  userId: string | null
  name: string | null
  email: string | null
  /** Paired name in that store, "Equipo principal", or the browser and system. */
  deviceName: string | null
  paired: boolean
  ip: string | null
  at: string
}

export type EmployeeSignedInDomainEvent = DomainEvent<EmployeeSignIn>

export const employeeSignInTopic = (storeId: string): string => `EMPLOYEE_SIGNED_IN:${storeId}`

/** Registered in server.ts: sign-in (REST) → store topic of the realtime subscription. */
export function employeeSignInSubscriber (pubsub: PubSub): DomainSubscriber<EmployeeSignedInDomainEvent> {
  return {
    eventName: EMPLOYEE_SIGNED_IN_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => {
      if (event.payload) await pubsub.publish(employeeSignInTopic(event.payload.storeId), event.payload)
    }
  }
}

export const newEmployeeSignIn = (input: Omit<EmployeeSignIn, 'eventId' | 'kind' | 'at'>, at = new Date()): EmployeeSignIn => ({
  ...input,
  eventId: randomUUID(),
  kind: 'SIGNED_IN',
  at: at.toISOString()
})

const eventType = new GraphQLObjectType({
  name: 'EmployeeSignedInEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    kind: { type: new GraphQLNonNull(GraphQLString) },
    via: { type: GraphQLString },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    userId: { type: GraphQLString },
    name: { type: GraphQLString },
    email: { type: GraphQLString },
    deviceName: { type: GraphQLString },
    paired: { type: GraphQLString, resolve: (event: EmployeeSignIn) => (event.paired ? 'true' : 'false') },
    ip: { type: GraphQLString },
    at: { type: new GraphQLNonNull(GraphQLString) }
  }
})

interface SocketContext { pubsub: PubSub, connectionParams?: Record<string, unknown> }

/**
 * employeeSignedIn(storeId): employees of the store signing in, for whoever may see the team
 * (employees:read). Authorized when subscribing.
 */
export const employeeSignedIn = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: SocketContext): Promise<AsyncIterableIterator<{ employeeSignedIn: EmployeeSignIn }>> => {
    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, QUERY_POLICIES.employeeSignedIn)
    const source = await storeEventStream<EmployeeSignIn>(
      ctx.pubsub,
      employeeSignInTopic(args.storeId),
      event => event.storeId === args.storeId,
      () => ({ eventId: randomUUID(), kind: 'READY', via: null, storeId: args.storeId, userId: null, name: null, email: null, deviceName: null, paired: false, ip: null, at: new Date().toISOString() })
    )
    const iterator: AsyncIterableIterator<{ employeeSignedIn: EmployeeSignIn }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        const item = await source.next()

        return item.done ? { done: true, value: undefined } : { done: false, value: { employeeSignedIn: item.value } }
      },
      async return () { await source.return?.(); return { done: true, value: undefined } },
      async throw (error?: unknown) { await source.return?.(); throw error }
    }

    return iterator
  }
}
