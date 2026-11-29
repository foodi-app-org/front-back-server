import { QueryTypes } from 'sequelize'

import { models } from '@shared/infrastructure/db'

import { DEFAULT_STALE_AFTER_MS } from '../application/use-cases/recover-sale-cancellation.usecase'
import { SaleCancellationRecoveryFactory } from './factories/sale-cancellations.factory'

/** Actor recorded in sale_cancellation_events for automatic transitions. */
export const RECOVERY_ACTOR_ID = 'system:cancellation-recovery'
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000

let timer: NodeJS.Timeout | null = null
let running = false

/** One pass over every store; a failing store never blocks the others. */
export const sweepStuckCancellations = async (staleAfterMs: number = DEFAULT_STALE_AFTER_MS): Promise<void> => {
  if (running) return
  running = true
  try {
    const sequelize = models.Store.sequelize
    if (!sequelize) return
    const stores = await sequelize.query<{ idStore: string }>('SELECT "idStore" FROM "public"."stores";', { type: QueryTypes.SELECT })
    for (const { idStore } of stores) {
      if (!idStore) continue
      try {
        const result = await SaleCancellationRecoveryFactory({ id: RECOVERY_ACTOR_ID, storeId: String(idStore) }).sweep(new Date(), staleAfterMs)
        if (result.linked || result.flagged || result.failed) {
          console.warn('[sales_cancellations] recovery sweep', { idStore, ...result })
        }
      } catch (error) {
        // Stores without the cancellations tables yet (older tenants) end up here.
        console.warn('[sales_cancellations] recovery sweep skipped store', { idStore, error: (error as Error).message })
      }
    }
  } finally {
    running = false
  }
}

/**
 * Periodically recovers paid cancellations stuck in PREPARED (see C-01).
 * Interval and age are configurable; set CANCELLATION_RECOVERY_INTERVAL_MS=0 to disable.
 */
export const bootstrapCancellationRecovery = (): void => {
  const interval = Number(process.env.CANCELLATION_RECOVERY_INTERVAL_MS ?? DEFAULT_INTERVAL_MS)
  const staleAfter = Number(process.env.CANCELLATION_RECOVERY_STALE_MS) || DEFAULT_STALE_AFTER_MS
  if (!interval || timer) return
  const run = () => sweepStuckCancellations(staleAfter).catch(error => {
    console.error('[sales_cancellations] recovery sweep failed:', (error as Error).message)
  })
  void run()
  timer = setInterval(() => { void run() }, interval)
  if (typeof timer.unref === 'function') timer.unref()
}

export const stopCancellationRecovery = (): void => {
  if (timer) clearInterval(timer)
  timer = null
}
