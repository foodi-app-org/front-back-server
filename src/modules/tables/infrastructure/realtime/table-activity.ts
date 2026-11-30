import { randomUUID } from 'node:crypto'

import type { PubSub } from 'graphql-subscriptions'

import { eventBus } from '@shared/infrastructure/event-bus'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'

import type { TableActivityEvent, TableActivityPublisher } from '../../application/table-sessions.ports'
import { TABLE_ACTIVITY_EVENT, type TableActivityDomainEvent } from '../../domain/events/table-activity.event'

/** Tenant-isolated topic: a subscriber only ever reads its own store's topic. */
export const tableActivityTopic = (storeId: string): string => `tables.activity:${storeId}`

/** READY is the first message of every (re)connection: clients reload the floor on it. */
export type TableActivitySignal = TableActivityEvent | (Omit<TableActivityEvent, 'eventType'> & { eventType: 'READY' })

/** Hands committed activity to the event bus. Never throws (the write already committed). */
export const busTableActivityPublisher: TableActivityPublisher = {
  publish (event) {
    const domainEvent: TableActivityDomainEvent = { name: TABLE_ACTIVITY_EVENT, occurredOn: new Date(event.occurredAt), payload: event }
    try {
      eventBus.publish(domainEvent)
    } catch {
      console.error('[tables-realtime] committed activity could not be published')
    }
  }
}

/** READY first, then every committed event of the store, in order (see storeEventStream). */
export async function tableActivityStream (pubsub: PubSub, storeId: string): Promise<AsyncIterableIterator<TableActivitySignal>> {
  return storeEventStream<TableActivitySignal>(pubsub, tableActivityTopic(storeId), event => event?.storeId === storeId, () => ({
    eventId: randomUUID(), eventType: 'READY', storeId, tableId: '', sessionId: null, saleId: null, version: null,
    occurredAt: new Date().toISOString(), actorId: 'system'
  }))
}
