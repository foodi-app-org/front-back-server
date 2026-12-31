import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { eventBus } from '@shared/infrastructure/event-bus'

import { CASH_MANAGEMENT_EVENT, type CashManagementChangedEvent } from '../../cash_management/domain/events/cash-management-changed.event'
import { createRewardsAchievementsRunner } from './program.factory'

const SWEEP_MS = 60_000
const NUDGE_DELAY_MS = 1_500

/**
 * Immediate evaluation without touching checkout: after a sales transaction commits, the existing
 * cash signal nudges the store (best effort, in memory). The periodic sweep is the durable path:
 * it re-evaluates any store whose facts fingerprint changed, so a lost nudge or a crash only delays.
 */
export function startRewardsAchievements(env: NodeJS.ProcessEnv = process.env): () => void {
  if (env.REWARDS_ACHIEVEMENTS === '0' || connect().getDialect() !== 'sqlite') return () => undefined
  let stopped = false
  const running = new Set<string>()
  const timers = new Map<string, NodeJS.Timeout>()
  const runStore = async (store: string, force = false): Promise<void> => {
    if (stopped || running.has(store) || isTenantSchemaOutdated(store)) return
    running.add(store)
    try {
      await createRewardsAchievementsRunner(store).run(force)
    } catch (error) {
      console.warn('[rewards] achievements evaluation failed', { store, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
    } finally {
      running.delete(store)
    }
  }
  const sweep = async (): Promise<void> => {
    try {
      for (const store of await listStoreIds()) {
        if (stopped) break
        await runStore(store)
      }
    } catch (error) {
      console.warn('[rewards] achievements sweep failed', { errorName: error instanceof Error ? error.name : 'Error' })
    }
  }
  const unsubscribe = eventBus.subscribe<CashManagementChangedEvent>({
    eventName: CASH_MANAGEMENT_EVENT,
    handler: async event => {
      const { storeId, topics } = event.payload

      if (stopped || !topics.includes('SALES')) return
      clearTimeout(timers.get(storeId))
      const timer = setTimeout(() => { timers.delete(storeId); void runStore(storeId, true) }, NUDGE_DELAY_MS)

      timer.unref()
      timers.set(storeId, timer)
    }
  })
  const interval = setInterval(() => { void sweep() }, SWEEP_MS)

  interval.unref()
  void sweep()

  return () => {
    stopped = true
    clearInterval(interval)
    for (const timer of timers.values()) clearTimeout(timer)
    unsubscribe()
  }
}
