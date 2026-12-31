import { randomUUID } from 'node:crypto'

import type { CashRepository } from '../../cash_management/domain/repositories/cash.repository'
import { firstEligibleMonth, rewardsMonth } from '../domain/monthly-period'

const PAGE_SIZE = 25
const LEASE_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000

export type ReconcileJob = { challengeId: string; monthKey: string; leaseId: string; attempts: number }
const after = (time: Date, ms: number): string => new Date(time.getTime() + ms).toISOString()

export class RewardsReconcileJobs {
  constructor(private readonly repository: CashRepository) {}

  /** Enqueue at most one additional closed month per challenge. The next sweep resumes from the durable job rows. */
  async schedule(afterChallengeId: string, now: Date): Promise<string> {
    return this.repository.transaction(async tx => {
      const store = this.repository.idStore
      const rows = await tx.query<{ challengeId: string; firstPublication: string | Date; lastMonth: string | null }>(`
        SELECT v."challengeId", MIN(v."publishedAt") AS "firstPublication",
          (SELECT MAX(j."monthKey") FROM ${tx.table('rewards_reconcile_jobs')} j
            WHERE j."idStore" = :store AND j."challengeId" = v."challengeId") AS "lastMonth"
        FROM ${tx.table('rewards_challenge_versions')} v
        WHERE v."idStore" = :store AND v."challengeId" > :after
        GROUP BY v."challengeId" ORDER BY v."challengeId" LIMIT ${PAGE_SIZE}
      `, { store, after: afterChallengeId })
      const dueAt = now.toISOString()

      for (const row of rows) {
        const date = row.firstPublication instanceof Date ? row.firstPublication : new Date(row.firstPublication)

        if (!Number.isFinite(date.getTime())) continue
        const monthKey = row.lastMonth ? rewardsMonth(row.lastMonth).endAt.slice(0, 7) : firstEligibleMonth(date)

        if (rewardsMonth(monthKey).endAt > dueAt) continue
        await tx.exec(`
          INSERT INTO ${tx.table('rewards_reconcile_jobs')} ("idStore","challengeId","monthKey","dueAt")
          VALUES (:store,:challengeId,:monthKey,:dueAt) ON CONFLICT ("idStore","challengeId","monthKey") DO NOTHING
        `, { store, challengeId: row.challengeId, monthKey, dueAt })
      }

      return rows.length === PAGE_SIZE ? rows[rows.length - 1].challengeId : ''
    })
  }

  async claim(now: Date): Promise<ReconcileJob | null> {
    const store = this.repository.idStore
    const dueAt = now.toISOString()

    return this.repository.transaction(async tx => {
      // Work is bounded per pass. An expired lease becomes eligible after a crash.
      const [candidate] = await tx.query<{ challengeId: string; monthKey: string; attempts: number }>(`
        SELECT "challengeId","monthKey","attempts" FROM ${tx.table('rewards_reconcile_jobs')}
        WHERE "idStore" = :store AND "dueAt" <= :dueAt
        ORDER BY "dueAt","challengeId","monthKey" LIMIT 1
      `, { store, dueAt })

      if (!candidate) return null
      const leaseId = randomUUID()
      const params = { ...candidate, store, dueAt, leaseId, expires: after(now, LEASE_MS) }

      await tx.exec(`
        UPDATE ${tx.table('rewards_reconcile_jobs')} SET "leaseId"=:leaseId,"dueAt"=:expires
        WHERE "idStore"=:store AND "challengeId"=:challengeId AND "monthKey"=:monthKey AND "dueAt" <= :dueAt
      `, params)
      const claimed = await tx.query(`
        SELECT "leaseId" FROM ${tx.table('rewards_reconcile_jobs')}
        WHERE "idStore"=:store AND "challengeId"=:challengeId AND "monthKey"=:monthKey AND "leaseId"=:leaseId
      `, params)

      return claimed.length ? { ...candidate, leaseId } : null
    })
  }

  async finish(job: ReconcileJob, now: Date, succeeded: boolean): Promise<void> {
    const attempts = succeeded ? 0 : Math.min(job.attempts + 1, 30)
    const delay = succeeded ? DAY_MS : Math.min(60_000 * 2 ** (attempts - 1), 6 * 60 * 60_000)

    await this.repository.transaction(tx => tx.exec(`
      UPDATE ${tx.table('rewards_reconcile_jobs')}
      SET "leaseId"=NULL,"dueAt"=:nextAt,"attempts"=:attempts,"lastSuccessAt"=COALESCE(:successAt,"lastSuccessAt")
      WHERE "idStore"=:store AND "challengeId"=:challengeId AND "monthKey"=:monthKey AND "leaseId"=:leaseId
    `, {
      ...job, store: this.repository.idStore, attempts, nextAt: after(now, delay),
      successAt: succeeded ? now.toISOString() : null
    }))
  }
}
