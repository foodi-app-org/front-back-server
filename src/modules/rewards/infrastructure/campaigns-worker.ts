import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'

import { createRewardsCampaigns, createRewardsDeliveries } from './campaigns.factory'
import { isCentralRewardsAvailable } from './central-wallet.factory'

const SWEEP_MS = 60_000

/**
 * Central-only sweep: automatic campaign credits/compensations and external deliveries.
 * Both services are idempotent, so overlapping or repeated passes are harmless.
 */
export function startRewardsCampaigns(env: NodeJS.ProcessEnv = process.env): () => void {
  if (env.REWARDS_CAMPAIGNS === '0' || !isCentralRewardsAvailable()) return () => undefined
  let stopped = false
  let busy = false
  const sweep = async (): Promise<void> => {
    if (busy || stopped) return
    busy = true
    try {
      for (const store of await listStoreIds()) {
        if (stopped) break
        if (isTenantSchemaOutdated(store)) continue
        try { await createRewardsCampaigns(store).run() } catch (error) {
          console.warn('[rewards] campaigns pass failed', { store, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
        }
        try { await createRewardsDeliveries(store).run() } catch (error) {
          console.warn('[rewards] deliveries pass failed', { store, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
        }
      }
    } catch (error) {
      console.warn('[rewards] campaigns sweep failed', { errorName: error instanceof Error ? error.name : 'Error' })
    } finally {
      busy = false
    }
  }
  const interval = setInterval(() => { void sweep() }, SWEEP_MS)

  interval.unref()
  void sweep()

  return () => { stopped = true; clearInterval(interval) }
}
