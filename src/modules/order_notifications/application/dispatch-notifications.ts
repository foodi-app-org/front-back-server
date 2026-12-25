import {
 CHANNEL_RETRY_MS, type DeliveryResult, outcomeOf, RATE_LIMIT_RETRY_MS
} from '../domain/notification-policy'
import type { NotificationChannel, OrderNotificationsRepository } from '../domain/order-notifications.ports'

export interface DispatchDeps {
  repository: OrderNotificationsRepository
  channel: NotificationChannel
  /** Devueltos por completo: hechos de la venta, fuera de este módulo. */
  isRefunded: (pCodeRef: string) => Promise<boolean>
  /** Cupo por hora del número del comercio; false = agotado. */
  allow: () => boolean
  onChanged: (pCodeRefs: string[]) => void
  now?: () => number
}

const BATCH = 50

/**
 * Envía lo que ya toca, de a uno y en orden. Todo control ocurre antes de `claim`; desde ahí el
 * mensaje pudo salir y solo su resultado decide si se reintenta.
 */
export async function dispatchDue ({ repository, channel, isRefunded, allow, onChanged, now = Date.now }: DispatchDeps): Promise<void> {
  onChanged(await repository.sweep(now()))
  for (;;) {
    const due = await repository.due(now(), BATCH)

    if (!due.length) return
    let progressed = false

    for (const item of due) {
      // Se consulta antes de cada envío: la sesión puede caerse a mitad de la cola.
      const { state, sessionId } = await channel.state()

      if (state === 'LOCKED') {
        await repository.close(item.id, 'SKIPPED', 'CHANNEL_LOCKED', now())
        onChanged([item.pCodeRef])
        progressed = true
        continue
      }
      if (state !== 'CONNECTED' || !sessionId) {
        onChanged(await repository.deferDue(now(), now() + CHANNEL_RETRY_MS, state === 'UNAVAILABLE' ? 'SERVICE_DOWN' : 'NOT_CONNECTED'))

        return
      }
      if (!allow()) {
        onChanged(await repository.deferDue(now(), now() + RATE_LIMIT_RETRY_MS, 'RATE_LIMITED'))

        return
      }
      const claim = await repository.claim(item.id, await isRefunded(item.pCodeRef), now())

      if (claim.kind === 'BUSY') continue
      progressed = true
      onChanged([item.pCodeRef])
      if (claim.kind === 'CLOSED') continue
      const result = await channel.send(sessionId, claim.phone, claim.message).catch((): DeliveryResult => 'UNKNOWN')

      await repository.complete(item.id, outcomeOf(result, claim.attempts), now())
      onChanged([item.pCodeRef])
    }
    // Todo lo pendiente está en manos de otro proceso: se retoma en la próxima pasada.
    if (!progressed) return
  }
}
