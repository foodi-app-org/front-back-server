import {
 BUSY_RETRY_MS, channelRetryMs, type DeliveryResult, ITEM_ERROR_RETRY_MS, outcomeOf
} from '../domain/notification-policy'
import type { NotificationChannel, OrderNotificationsRepository } from '../domain/order-notifications.ports'

export interface DispatchDeps {
  repository: OrderNotificationsRepository
  channel: NotificationChannel
  /** Devueltos por completo: hechos de la venta, fuera de este módulo. */
  isRefunded: (pCodeRef: string) => Promise<boolean>
  onChanged: (pCodeRefs: string[]) => void
  now?: () => number
  /** El proceso se está apagando: no se toma ningún aviso más. */
  stopped?: () => boolean
  /** Un aviso falló de forma inesperada: se aplaza solo ese. */
  onError?: (pCodeRef: string, error: unknown) => void
}

const BATCH = 50

/**
 * Envía lo que ya toca, de a uno y en orden. El último control (etapa, ajustes, contacto) lo hace
 * `claim` en la transacción que pasa el aviso a SENDING; desde ahí el mensaje pudo salir: su
 * resultado y lo que haya ocurrido con el pedido mientras tanto deciden si se reintenta.
 * Un fallo del canal o de la cola interrumpe la pasada; el de un aviso, solo lo aplaza.
 */
export async function dispatchDue ({ repository, channel, isRefunded, onChanged, now = Date.now, stopped = () => false, onError }: DispatchDeps): Promise<void> {
  onChanged(await repository.sweep(now()))
  for (;;) {
    const due = await repository.due(now(), BATCH)

    if (!due.length) return
    let progressed = false

    for (const item of due) {
      if (stopped()) return
      // Se consulta antes de cada envío: la sesión puede caerse a mitad de la cola.
      const { state, sessionId } = await channel.state()

      if (state === 'LOCKED') {
        await repository.close(item.id, 'SKIPPED', 'CHANNEL_LOCKED', now())
        onChanged([item.pCodeRef])
        progressed = true
        continue
      }
      if (state !== 'CONNECTED' || !sessionId) {
        onChanged(await repository.deferDue(now(), channelRetryMs, state === 'UNAVAILABLE' ? 'SERVICE_DOWN' : 'NOT_CONNECTED'))

        return
      }
      try {
        const refunded = await isRefunded(item.pCodeRef)

        // El apagado pudo empezar durante las consultas anteriores.
        if (stopped()) return
        const claim = await repository.claim(item.id, refunded, now())

        if (claim.kind === 'BUSY') {
          // Sin efecto si ya no está pendiente; si espera a otro envío del pedido, no ocupa la cola.
          await repository.defer(item.id, now() + BUSY_RETRY_MS, now())
          continue
        }
        progressed = true
        onChanged([item.pCodeRef])
        if (claim.kind === 'CLOSED') continue
        const result = await channel.send(sessionId, claim.phone, claim.message).catch((): DeliveryResult => 'UNKNOWN')
        const outcome = outcomeOf(result, claim.attempts)

        await repository.complete(item.id, outcome, now())
        onChanged([item.pCodeRef])
      } catch (error) {
        onError?.(item.pCodeRef, error)
        // Si ya estaba en SENDING no cambia: `sweep` lo cierra sin reenviarlo.
        await repository.defer(item.id, now() + ITEM_ERROR_RETRY_MS, now())
        progressed = true
      }
    }
    // Todo lo pendiente está en manos de otro proceso: se retoma en la próxima pasada.
    if (!progressed) return
  }
}
