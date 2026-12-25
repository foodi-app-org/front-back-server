import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { LogWarning } from '@shared/utils/logger.utils'

import { stopsDelivery } from '../application/fiscal-delivery'
import {
 scheduleFiscal, scheduleStopped, startSchedule, stopSchedule, SWEEP_MS
} from '../infrastructure/fiscal-schedule'
import { missingTable } from '../infrastructure/missing-table'
import { recordFiscalIntent } from '../infrastructure/repositories/record-intent'
import { closeCancellations, fiscalContext } from './fiscal.factory'

type Context = ReturnType<typeof fiscalContext>
const BATCH = 25
const DAY_MS = 86_400_000
/** Espera máxima al cerrar: un envío en curso se consulta al volver, no se pierde. */
const STOP_GRACE_MS = 5_000
const running = new Map<string, { job: Promise<void>, again: boolean }>()
const swept = new Map<string, { lastMs: number, fullMs: number }>()
const warn = (storeId: string, error: unknown): void => { if (!missingTable(error)) LogWarning(`[electronic-invoicing] ${storeId}: ${error instanceof Error ? error.message : String(error)}`) }

/** Expide lo pendiente. No repite una intención en la misma pasada: un fallo al guardar no la vuelve un ciclo. */
export async function issuePending (storeId: string, { repository, engine }: Context): Promise<void> {
  if (!(await repository.settings()).enabled) return
  const seen = new Set<string>()

  for (;;) {
    const fresh = (await repository.dueIntents(Date.now(), BATCH)).filter(intent => !seen.has(intent.id))

    if (!fresh.length || scheduleStopped()) return
    for (const intent of fresh) {
      seen.add(intent.id)
      await engine.issue(intent).catch(error => { warn(storeId, error) })
    }
  }
}

/** Transmite lo vencido, también con el módulo apagado: lo expedido debe llegar a la DIAN. */
async function transmitPending (storeId: string, { repository, engine }: Context): Promise<void> {
  for (const id of await repository.dueDocuments(Date.now(), BATCH)) {
    if (scheduleStopped()) return
    await engine.transmit(id).catch(error => { warn(storeId, error) })
  }
}

const DELIVERY_WINDOW_MS = 3 * DAY_MS

/** Hasta dónde se cerró ya lo que quedó fuera de la ventana: cada pasada no vuelve a recorrer el historial. */
const expired = new Map<string, number>()

/**
 * Envía lo que la DIAN validó, si el comercio lo pidió. Lo que el equipo no pudo enviar en la ventana no se pierde en
 * silencio: queda como fallido, con el motivo, para que una persona lo reenvíe.
 */
export async function deliverPending (storeId: string, { repository, delivery }: Context, now = Date.now()): Promise<void> {
  const { emailSinceMs } = await repository.settings()

  const windowStart = now - DELIVERY_WINDOW_MS
  const from = emailSinceMs ? Math.max(emailSinceMs, windowStart) : now

  // Lo que ya no se va a repetir queda como fallo definitivo, no a la espera.
  await repository.settleRetries(from)
  if (!emailSinceMs) return
  let cause = 'el envío automático estuvo detenido'

  for (const id of [...await repository.undelivered(from, null, BATCH), ...await repository.deliveryRetries(from, now, BATCH)]) {
    if (scheduleStopped()) return
    try {
      // El correo no responde o rechaza la cuenta: insistir con los demás solo repite el fallo.
      if (await delivery.send(id, null, 'AUTO', 'system') === 'NOT_SENT') { cause = 'el servidor de correo no estuvo disponible'; break }
    } catch (error) {
      warn(storeId, error)
      if (stopsDelivery(error)) { cause = (error as Error).message; break }
    }
  }
  const start = Math.max(emailSinceMs, expired.get(storeId) ?? 0)

  if (start >= windowStart) return
  const late = await repository.undelivered(start, windowStart, BATCH)

  for (const id of late) await delivery.expire(id, `No se envió en los 3 días siguientes a la validación: ${cause}`, 'system')
  if (late.length < BATCH) expired.set(storeId, windowStart)
}

/** Una pasada por comercio y tarea. Un despertar que llega con la pasada en curso la repite: no se pierde. */
const once = (key: string, work: () => Promise<void>): Promise<void> => {
  const current = running.get(key)

  if (current) { current.again = true

 return current.job }
  const entry = { again: false, job: Promise.resolve() }

  running.set(key, entry)
  entry.job = (async () => {
    try { do { entry.again = false; await work() } while (entry.again && !scheduleStopped()) } finally { running.delete(key) }
  })()

  return entry.job
}
const later = (storeId: string, at: number | null): void => { if (at !== null) scheduleFiscal(storeId, Math.max(at, Date.now() + 1000)) }

/**
 * Dos trabajos independientes por comercio: la DIAN lenta no retrasa numerar ni firmar las ventas nuevas. Cada uno
 * agenda solo su cola; si no, expedir se despertaría sin descanso mientras una transmisión sigue en curso.
 */
export async function runFiscal (storeId: string, context: Context = fiscalContext(storeId)): Promise<void> {
  const { repository } = context
  const send = (): Promise<void> => once(`${storeId}:send`, async () => {
    try { await transmitPending(storeId, context); later(storeId, await repository.nextDocumentAtMs()) } catch (error) { warn(storeId, error) }
  })
  const issue = (): Promise<void> => once(`${storeId}:issue`, async () => {
    try {
      await issuePending(storeId, context)
      if ((await repository.settings()).enabled) later(storeId, await repository.nextIntentAtMs())
    } catch (error) { warn(storeId, error) }
  })

  await issue()
  await send()
  // Aparte: un servidor de correo lento no retrasa la siguiente transmisión.
  void once(`${storeId}:mail`, () => deliverPending(storeId, context).catch(error => { warn(storeId, error) }))
}

/**
 * Recupera ventas y devoluciones cuya intención no quedó registrada. El historial completo se recorre al arrancar y una
 * vez al día; entre tanto basta la última ventana, para no ocupar la única conexión de SQLite.
 */
export async function reconcileFiscal (storeId: string, { repository, source }: Context = fiscalContext(storeId), now = Date.now()): Promise<number> {
  const settings = await repository.settings()

  if (!settings.enabled || settings.activatedAtMs === null) return 0
  const last = swept.get(storeId)
  const full = !last || now - last.fullMs >= DAY_MS
  const missing = await source.missing(full ? settings.activatedAtMs : Math.max(settings.activatedAtMs, last.lastMs - 2 * SWEEP_MS))

  if (missing.length) await repository.transaction(async transaction => { for (const item of missing) await recordFiscalIntent(storeId, transaction, item) })
  // Con un lote lleno puede quedar más: la próxima vuelta repite desde el mismo punto.
  if (missing.length < 200) swept.set(storeId, { lastMs: now, fullMs: full ? now : last!.fullMs })

  return missing.length
}

export function startFiscal (): () => Promise<void> {
  startSchedule(runFiscal)
  const sweep = async (): Promise<void> => {
    for (const storeId of await listStoreIds()) {
      if (scheduleStopped()) return
      try {
        const context = fiscalContext(storeId)

        await reconcileFiscal(storeId, context)
        // También apagado: la nota ya validada cierra su cancelación.
        await closeCancellations(storeId, context.source).catch(error => { warn(storeId, error) })
        void once(`${storeId}:mail`, () => deliverPending(storeId, context).catch(error => { warn(storeId, error) }))
        later(storeId, await context.repository.nextDocumentAtMs())
        if ((await context.repository.settings()).enabled) later(storeId, await context.repository.nextIntentAtMs())
      } catch (error) { warn(storeId, error) }
    }
  }
  const safe = (): void => { void sweep().catch(error => { warn('*', error) }) }

  safe()
  const interval = setInterval(safe, SWEEP_MS)

  interval.unref?.()

  return async () => {
    stopSchedule()
    clearInterval(interval)
    let timer: NodeJS.Timeout | undefined

    await Promise.race([Promise.allSettled([...running.values()].map(entry => entry.job)), new Promise(resolve => { timer = setTimeout(resolve, STOP_GRACE_MS) })])
    clearTimeout(timer)
  }
}
