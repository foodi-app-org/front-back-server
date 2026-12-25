import type { PubSub } from 'graphql-subscriptions'

import type { OrderNotification } from '../../domain/order-notifications.ports'
import { scheduleOrderNotifications } from '../../infrastructure/dispatcher'
import { publishOrderNotifications } from '../../infrastructure/realtime/order-notifications-events'

/** Con el cambio de etapa ya confirmado: programa el envío y refresca las demás sesiones. No lanza. */
export async function afterStageChange (pubsub: PubSub | undefined, storeId: string, move: { pCodeRef: string, notification?: unknown }): Promise<void> {
  const notification = move.notification as OrderNotification | null | undefined

  if (notification?.status === 'PENDING') scheduleOrderNotifications(storeId, notification.nextAttemptAtMs)
  await publishOrderNotifications(pubsub, storeId, 'ORDERS', [move.pCodeRef])
}
