import { createHourlyQuota } from '@modules/whatsapp_sessions/application/whatsapp-sessions.service'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { LogWarning } from '@shared/utils/logger.utils'
import type { PubSub } from 'graphql-subscriptions'

import { dispatchDue } from '../application/dispatch-notifications'
import { publishOrderNotifications } from './realtime/order-notifications-events'
import { SequelizeOrderNotificationsRepository } from './repositories/sequelize-order-notifications.repository'
import { isFullyRefunded } from './sale-state'
import { whatsappChannel } from './whatsapp-channel'

const HOUR = 60 * 60_000
/** Red de seguridad; el trabajo normal lo programa cada aviso con su propia hora. */
const SAFETY_SWEEP_MS = 5 * 60_000
/** El tablero ya conserva el historial de movimientos: los avisos se guardan 180 días. */
const RETENTION_MS = 180 * 24 * HOUR
const PER_HOUR = Number(process.env.WHATSAPP_ORDER_NOTICES_PER_HOUR ?? 200)
const quota = createHourlyQuota(Number.isFinite(PER_HOUR) && PER_HOUR > 0 ? PER_HOUR : 200)
const timers = new Map<string, { at: number, timer: NodeJS.Timeout }>()
const running = new Map<string, Promise<void>>()
let pubsub: PubSub | null = null
let stopped = true
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Envía ahora lo que toque en un comercio y programa lo siguiente. Una sola pasada por comercio a la vez. */
export const runOrderNotifications = (storeId: string): Promise<void> => {
  const current = running.get(storeId)

  if (current) return current
  const repository = new SequelizeOrderNotificationsRepository(storeId)
  const job = (async () => {
    try {
      await dispatchDue({
        repository,
        channel: whatsappChannel(storeId),
        isRefunded: pCodeRef => isFullyRefunded(storeId, pCodeRef),
        allow: () => quota(storeId) !== null,
        onChanged: pCodeRefs => { void publishOrderNotifications(pubsub, storeId, 'ORDERS', pCodeRefs) }
      })
    } catch (error) {
      // Comercio sin migrar: aún no hay avisos que enviar.
      if (!/no such table|does not exist/i.test(message(error))) LogWarning(`[order-notifications] ${storeId}: ${message(error)}`)
    }
  })().finally(async () => {
    running.delete(storeId)
    const next = await repository.nextDueAtMs().catch(() => null)

    // Nunca en bucle: lo que quedó sin tomar espera al menos un segundo.
    if (next !== null) scheduleOrderNotifications(storeId, Math.max(next, Date.now() + 1000))
  })

  running.set(storeId, job)

  return job
}

/** Programa la próxima pasada del comercio (se queda con la más cercana). No bloquea a quien llama. */
export const scheduleOrderNotifications = (storeId: string, atMs: number): void => {
  if (stopped) return
  const current = timers.get(storeId)

  if (current && current.at <= atMs) return
  if (current) clearTimeout(current.timer)
  const timer = setTimeout(() => {
    timers.delete(storeId)
    void runOrderNotifications(storeId)
  }, Math.min(Math.max(0, atMs - Date.now()), SAFETY_SWEEP_MS))

  timer.unref?.()
  timers.set(storeId, { at: atMs, timer })
}

/** Al arrancar retoma lo que quedó pendiente de la ejecución anterior. */
export function startOrderNotifications (events: PubSub): () => void {
  pubsub = events
  stopped = false
  let lastPurge = 0
  const sweep = async (): Promise<void> => {
    const purge = Date.now() - lastPurge > 24 * HOUR

    if (purge) lastPurge = Date.now()
    for (const storeId of await listStoreIds()) {
      if (stopped) return
      const repository = new SequelizeOrderNotificationsRepository(storeId)

      try {
        const next = await repository.nextDueAtMs()

        if (next !== null) scheduleOrderNotifications(storeId, next)
        if (purge) await repository.purge(Date.now() - RETENTION_MS)
      } catch (error) {
        if (!/no such table|does not exist/i.test(message(error))) LogWarning(`[order-notifications] ${storeId}: ${message(error)}`)
      }
    }
  }
  const safeSweep = (): void => { void sweep().catch(error => { LogWarning(`[order-notifications] ${message(error)}`) }) }

  safeSweep()
  const interval = setInterval(safeSweep, SAFETY_SWEEP_MS)

  interval.unref?.()

  return () => {
    stopped = true
    clearInterval(interval)
    for (const { timer } of timers.values()) clearTimeout(timer)
    timers.clear()
  }
}
