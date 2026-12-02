import { randomUUID } from 'node:crypto'

import type { PubSub } from 'graphql-subscriptions'

import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'
import { LogDanger } from '@shared/utils/logger.utils'

/** Tópico aislado por comercio: un suscriptor solo lee el de su tienda. */
export const pendingSalesTopic = (storeId: string): string => `pending_sales.activity:${storeId}`

export type PendingSalesEventType =
  | 'READY'
  | 'SAVED'
  | 'CLAIMED'
  | 'RELEASED'
  | 'CANCELLED'
  | 'DELETED'
  | 'COMPLETED'
  | 'REFERENCE'

export interface PendingSalesActivity {
  eventId: string
  eventType: PendingSalesEventType
  storeId: string
  pendingSaleId: string | null
  ticket: string | null
  actorId: string | null
  occurredAt: string
}

/**
 * Publica un cambio YA confirmado (después del commit). Nunca lanza: la
 * escritura ya está guardada y los clientes se resincronizan con READY.
 * @param pubsub PubSub del servidor.
 * @param event Cambio confirmado.
 */
/**
 * Visibility policy for one delivered event: an OWN subscriber gets a bare invalidation for other
 * employees' orders (no id, ticket or actor); ALL, or the subscriber's own action, goes through intact.
 */
export const redactPendingSalesEvent = (event: PendingSalesActivity, scope: 'ALL' | 'OWN', userId: string): PendingSalesActivity =>
  scope === 'ALL' || event.actorId === userId ? event : { ...event, pendingSaleId: null, ticket: null, actorId: null }

export async function publishPendingSalesActivity (
  pubsub: PubSub | undefined,
  event: Omit<PendingSalesActivity, 'eventId' | 'occurredAt'>
): Promise<void> {
  if (!pubsub) return
  try {
    await pubsub.publish(pendingSalesTopic(event.storeId), { ...event, eventId: randomUUID(), occurredAt: new Date().toISOString() })
  } catch {
    LogDanger('[pending-sales-realtime] committed activity could not be published')
  }
}

/**
 * READY primero (al conectar o reconectar el cliente recarga la lista) y luego
 * cada cambio confirmado de la tienda, en orden.
 * @param pubsub PubSub del servidor.
 * @param storeId Comercio.
 * @returns Iterador de eventos.
 */
export async function pendingSalesStream (pubsub: PubSub, storeId: string): Promise<AsyncIterableIterator<PendingSalesActivity>> {
  return await storeEventStream<PendingSalesActivity>(pubsub, pendingSalesTopic(storeId), event => event?.storeId === storeId, () => ({
    eventId: randomUUID(),
    eventType: 'READY',
    storeId,
    pendingSaleId: null,
    ticket: null,
    actorId: 'system',
    occurredAt: new Date().toISOString()
  }))
}
