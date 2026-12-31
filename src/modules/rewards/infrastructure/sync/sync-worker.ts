import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import { SequelizeSalesFactsRepository } from '../../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { RewardsProgramService } from '../../application/program-service'
import { isCentralRewardsAvailable } from '../central-wallet.factory'
import { createRewardsRepository } from '../sqlite-repository'
import {
 HttpSyncTransport, parseSyncLinks, type SyncLink, syncOnce, type SyncTransport
} from './sync-client'
import { RewardsSyncOutbox } from './sync-outbox'

const INTERVAL_MS = 60_000

/**
 * Installation-side worker. Runs only on a local backend (never on the central authority) with
 * REWARDS_SYNC_URL and REWARDS_SYNC_LINKS. Checkout never waits for it.
 */
export function startRewardsSync(env: NodeJS.ProcessEnv = process.env): () => void {
  if (!env.REWARDS_SYNC_URL || !env.REWARDS_SYNC_LINKS || isCentralRewardsAvailable() || connect().getDialect() !== 'sqlite') return () => undefined
  let links: SyncLink[]
  let transport: SyncTransport

  try {
    links = parseSyncLinks(env.REWARDS_SYNC_LINKS)
    transport = new HttpSyncTransport(env.REWARDS_SYNC_URL)
  } catch (error) {
    console.warn('[rewards-sync] disabled', { reason: error instanceof Error ? error.message : 'INVALID_CONFIG' })

    return () => undefined
  }
  const configured = env.REWARDS_SYNC_COVERAGE_FROM ? new Date(env.REWARDS_SYNC_COVERAGE_FROM) : null

  if (configured && !Number.isFinite(configured.getTime())) {
    console.warn('[rewards-sync] disabled', { reason: 'REWARDS_SYNC_COVERAGE_FROM_INVALID' })

    return () => undefined
  }
  const coverageFrom = configured?.toISOString()
  let stopped = false
  let running = false
  const sweep = async (): Promise<void> => {
    if (stopped || running) return
    running = true
    try {
      for (const link of links) {
        if (stopped) break
        if (isTenantSchemaOutdated(link.storeId)) continue
        try {
          const repository = createRewardsRepository(link.storeId)
          const outbox = new RewardsSyncOutbox(repository, new SequelizeSalesFactsRepository(link.storeId, repository), {
            installationId: link.installationId, coverageFrom
          })

          await syncOnce(outbox, transport, link, new RewardsProgramService(repository))
        } catch (error) {
          console.warn('[rewards-sync] pass failed', { store: link.storeId, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
        }
      }
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => { void sweep() }, INTERVAL_MS)

  timer.unref()
  void sweep()

  return () => { stopped = true; clearInterval(timer) }
}
