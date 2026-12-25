import { randomUUID } from 'node:crypto'

import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'
import { LogWarning } from '@shared/utils/logger.utils'
import type { PubSub } from 'graphql-subscriptions'

/** Invalidación sin datos del cliente: quien la recibe vuelve a consultar lo que puede ver. */
export interface OrderNotificationsChange {
  eventId: string
  /** READY: resincronizar (al conectar o reconectar). ORDERS: cambió el aviso de `pCodeRefs`. SETTINGS: cambiaron los ajustes. */
  eventType: 'READY' | 'ORDERS' | 'SETTINGS'
  storeId: string
  pCodeRefs: string[]
}

const topic = (storeId: string): string => `order_notifications.changed:${storeId}`

export async function publishOrderNotifications (pubsub: PubSub | null | undefined, storeId: string, eventType: 'ORDERS' | 'SETTINGS', pCodeRefs: string[] = []): Promise<void> {
  if (!pubsub || (eventType === 'ORDERS' && !pCodeRefs.length)) return
  try {
    await pubsub.publish(topic(storeId), { eventId: randomUUID(), eventType, storeId, pCodeRefs: [...new Set(pCodeRefs)] } satisfies OrderNotificationsChange)
  } catch (error) {
    LogWarning(`[order-notifications] cambio no publicado: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const orderNotificationsStream = (pubsub: PubSub, storeId: string): Promise<AsyncIterableIterator<OrderNotificationsChange>> =>
  storeEventStream<OrderNotificationsChange>(pubsub, topic(storeId), event => event?.storeId === storeId,
    () => ({ eventId: randomUUID(), eventType: 'READY', storeId, pCodeRefs: [] }))
