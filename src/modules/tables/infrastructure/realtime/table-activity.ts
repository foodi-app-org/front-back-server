import { randomUUID } from 'node:crypto'

import { handlesTab } from '@shared/infrastructure/authorization/visibility-scope'
import { eventBus } from '@shared/infrastructure/event-bus'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'
import type { PubSub } from 'graphql-subscriptions'

import type { TableActivityEvent, TableActivityPublisher } from '../../application/table-sessions.ports'
import { TABLE_ACTIVITY_EVENT, type TableActivityDomainEvent } from '../../domain/events/table-activity.event'

/** Tenant-isolated topic: a subscriber only ever reads its own store's topic. */
export const tableActivityTopic = (storeId: string): string => `tables.activity:${storeId}`

/** READY is the first message of every (re)connection: clients reload the floor on it. */
export type TableActivitySignal = TableActivityEvent | (Omit<TableActivityEvent, 'eventType'> & { eventType: 'READY' })

/** What a subscriber receives: an OWN subscriber may get ids and actor blanked out. */
export type DeliveredTableActivity = Omit<TableActivityEvent, 'eventType' | 'actorId'> & { eventType: TableActivitySignal['eventType']; actorId: string | null }

/**
 * Visibility policy for one delivered event (same as pending sales): an OWN subscriber gets a bare
 * invalidation (table only) for tabs handled by someone else; ALL, its own action, a tab it handles
 * or a READY resync go through intact.
 */
export const redactTableEvent = (event: TableActivitySignal, viewer: { scope: 'ALL' | 'OWN'; userId: string; handles: boolean }): DeliveredTableActivity =>
  viewer.scope === 'ALL' || event.eventType === 'READY' || event.actorId === viewer.userId || viewer.handles
    ? event
    : { ...event, sessionId: null, saleId: null, actorId: null }

type TabHandler = { assignedTo?: string | null; openedBy?: string | null }

/**
 * One tab lookup per committed event, shared by every subscriber of the store (same row for all):
 * `storeId:eventId` → in-flight/settled Promise, short TTL and bounded size. A failed lookup is
 * dropped (not cached) so a later event retries.
 */
export const createTabLookupMemo = (
  load: (storeId: string, sessionId: string) => Promise<TabHandler | null>,
  { ttlMs = 10_000, max = 500, now = Date.now }: { ttlMs?: number; max?: number; now?: () => number } = {}
) => {
  const cache = new Map<string, { at: number; value: Promise<TabHandler | null> }>()

  return async (storeId: string, eventId: string, sessionId: string): Promise<TabHandler | null> => {
    const key = `${storeId}:${eventId}`
    const at = now()
    const hit = cache.get(key)

    if (hit && at - hit.at < ttlMs) return await hit.value
    for (const [entryKey, entry] of cache) if (at - entry.at >= ttlMs) cache.delete(entryKey)
    while (cache.size >= max) cache.delete(cache.keys().next().value as string)
    const value = load(storeId, sessionId)

    cache.set(key, { at, value })
    value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key) })

    return await value
  }
}

/**
 * Applies the visibility policy to one event for one subscriber. Fail-closed: if the tab cannot be
 * read, the event is delivered redacted (the stream stays open; authorization errors still close it).
 */
export const visibleTableEvent = async (
  event: TableActivitySignal,
  viewer: { scope: 'ALL' | 'OWN'; userId: string },
  findTab: (sessionId: string) => Promise<TabHandler | null>
): Promise<DeliveredTableActivity> => {
  let handles = false

  if (viewer.scope === 'OWN' && event.eventType !== 'READY' && event.actorId !== viewer.userId && event.sessionId) {
    try {
      const tab = await findTab(event.sessionId)

      handles = tab !== null && handlesTab(tab, viewer.userId)
    } catch {
      handles = false
    }
  }

  return redactTableEvent(event, { ...viewer, handles })
}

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
