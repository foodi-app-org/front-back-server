import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'

import { RewardsProgramService } from '../application/program-service'
import { RewardsProgressService } from '../application/progress'
import { RewardsReconcileJobs } from './reconcile-jobs'
import { createRewardsRepository } from './sqlite-repository'
import { RewardsFactsSource } from './sync/synced-sales-facts'

const INTERVAL_MS = 60_000
const STORE_JOB_LIMIT = 5

export const REWARDS_WORKER_ACTOR = 'system:rewards-reconciliation'

export function startRewardsReconciliation (env: NodeJS.ProcessEnv = process.env): () => void {
  if (env.REWARDS_AUTO_RECONCILE !== '1' || connect().getDialect() !== 'sqlite') return () => undefined
  const cursors = new Map<string, string>()
  let stopped = false
  let running = false
  const sweep = async (): Promise<void> => {
    if (stopped || running) return
    running = true
    try {
      const stores = await listStoreIds()
      const currentStores = new Set(stores)

      for (const store of cursors.keys()) if (!currentStores.has(store)) cursors.delete(store)
      for (const store of stores) {
        if (stopped) break
        if (isTenantSchemaOutdated(store)) continue
        try {
          const repository = createRewardsRepository(store)
          const jobs = new RewardsReconcileJobs(repository)
          const program = new RewardsProgramService(repository)
          const progress = new RewardsProgressService(repository, new RewardsFactsSource(store, repository), undefined, (tx, cause) => program.recordTransition(tx, cause))

          cursors.set(store, await jobs.schedule(cursors.get(store) ?? '', new Date()))
          for (let count = 0; count < STORE_JOB_LIMIT && !stopped; count++) {
            const job = await jobs.claim(new Date())

            if (!job) break
            let succeeded = false

            try {
              await progress.reconcile(job.challengeId, job.monthKey, REWARDS_WORKER_ACTOR)
              succeeded = true
            } catch (error) {
              console.warn('[rewards] reconciliation failed', { store, challengeId: job.challengeId, month: job.monthKey, errorName: error instanceof Error ? error.name : 'Error' })
            }
            await jobs.finish(job, new Date(), succeeded)
          }
        } catch (error) {
          console.warn('[rewards] sweep failed for tenant', { store, errorName: error instanceof Error ? error.name : 'Error' })
        }
      }
    } catch (error) {
      console.warn('[rewards] store discovery failed', { errorName: error instanceof Error ? error.name : 'Error' })
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => { void sweep() }, INTERVAL_MS)

  timer.unref()
  void sweep()

  return () => {
    stopped = true
    clearInterval(timer)
  }
}
