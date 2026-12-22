import { randomUUID } from 'node:crypto'

import { GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import type { PubSub } from 'graphql-subscriptions'

import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { DomainEvent, DomainSubscriber } from '@shared/domain/EventBus'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { eventBus } from '@shared/infrastructure/event-bus'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'

export const DEVICE_PAIRED_EVENT = 'device_pairing.device_paired'

/** A pairing code of `storeId` was redeemed: whoever shows that code hides it. */
export interface DevicePaired {
  eventId: string
  /** PAIRED, or READY (sent once on (re)subscription: clients ignore it). */
  kind: 'PAIRED' | 'READY'
  storeId: string
  codeId: string | null
  deviceId: string | null
  deviceName: string | null
  at: string
}

export const devicePairedTopic = (storeId: string): string => `DEVICE_PAIRED:${storeId}`

/** Registered in server.ts: redeemed code (REST) → store topic. */
export function devicePairedSubscriber (pubsub: PubSub): DomainSubscriber<DomainEvent<DevicePaired>> {
  return {
    eventName: DEVICE_PAIRED_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => {
      if (event.payload) await pubsub.publish(devicePairedTopic(event.payload.storeId), event.payload)
    }
  }
}

/** Best effort: the pairing already succeeded. */
export const announceDevicePaired = (input: { storeId: string, codeId: string, deviceId: string, deviceName: string }): void => {
  try {
    eventBus.publish({
      name: DEVICE_PAIRED_EVENT,
      occurredOn: new Date(),
      payload: { ...input, eventId: randomUUID(), kind: 'PAIRED', at: new Date().toISOString() } satisfies DevicePaired
    })
  } catch (error) {
    console.error('[device-pairing] announce paired:', error instanceof Error ? error.message : error)
  }
}

const eventType = new GraphQLObjectType({
  name: 'DevicePairedEvent',
  fields: {
    eventId: { type: new GraphQLNonNull(GraphQLString) },
    kind: { type: new GraphQLNonNull(GraphQLString) },
    storeId: { type: new GraphQLNonNull(GraphQLString) },
    codeId: { type: GraphQLString },
    deviceId: { type: GraphQLString },
    deviceName: { type: GraphQLString },
    at: { type: new GraphQLNonNull(GraphQLString) }
  }
})

interface SocketContext { pubsub: PubSub, connectionParams?: Record<string, unknown> }

/** devicePaired(storeId): codes of the store redeemed (whoever may see the devices settings). */
export const devicePaired = {
  type: new GraphQLNonNull(eventType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  subscribe: async (_root: unknown, args: { storeId: string }, ctx: SocketContext): Promise<AsyncIterableIterator<{ devicePaired: DevicePaired }>> => {
    await authorizeCashSubscriber(ctx.connectionParams, args.storeId, QUERY_POLICIES.devicePaired)
    const source = await storeEventStream<DevicePaired>(
      ctx.pubsub,
      devicePairedTopic(args.storeId),
      event => event.storeId === args.storeId,
      () => ({ eventId: randomUUID(), kind: 'READY', storeId: args.storeId, codeId: null, deviceId: null, deviceName: null, at: new Date().toISOString() })
    )
    const iterator: AsyncIterableIterator<{ devicePaired: DevicePaired }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        const item = await source.next()

        return item.done ? { done: true, value: undefined } : { done: false, value: { devicePaired: item.value } }
      },
      async return () { await source.return?.(); return { done: true, value: undefined } },
      async throw (error?: unknown) { await source.return?.(); throw error }
    }

    return iterator
  }
}
