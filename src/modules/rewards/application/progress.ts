import { randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import type { SaleFacts } from '../../sales/domain/sale-settlement'
import { validateXp } from '../domain/experience'
import { rewardsMonth } from '../domain/monthly-period'
import { evaluateRewardRule } from '../domain/rule-engine'
import {
 readSalesMetric, SALES_METRICS, salesMetricSnapshot
} from '../domain/sales-metrics'

type ProgressKey = { store: string; challenge: string; start: string }
export type RewardsProgress = {
  challengeId: string
  periodStart: string
  challengeVersion: number
  evaluatedAt: string
  matched: boolean
  explanation: string
  xp: number
}
type ProgressRow = Omit<RewardsProgress, 'matched'> & { matched: boolean | number; ledgerRevision: number }
export type RewardsXpEntry = {
  id: string
  challengeId: string
  challengeVersion: number
  periodStart: string
  revision: number
  delta: number
  actorId: string
  createdAt: string
}

/** Called inside the reconciliation transaction after an XP adjustment (level history, notifications). */
export type XpChangedHook = (tx: TransactionPort, cause: { reason: string; causeRef: string; actorId: string }) => Promise<unknown>

export interface RewardsProgressFacts {
  cohort(range: { startAt: string; endAt: string }, tx: TransactionPort): Promise<SaleFacts[]>
}

function view(row: ProgressRow): RewardsProgress {
  const { ledgerRevision: _, ...fields } = row

  return { ...fields, matched: Boolean(row.matched) }
}

export async function readRewardsXpBalance(tx: TransactionPort, store: string): Promise<string> {
  const [row] = await tx.query<{ total: string }>(`
    SELECT CAST(COALESCE(SUM("delta"),0) AS TEXT) AS "total"
    FROM ${tx.table('rewards_xp_ledger')} WHERE "idStore"=:store
  `, { store })

  return row.total
}

/**
 * Standing used for the CURRENT level. Medals are history and keep their XP in the ledger, but a medal
 * whose facts no longer hold (`unbackedSince`, e.g. its only sale was refunded) does not support the
 * current level: neither its requirement nor its XP count until the backing returns. The historical
 * XP and the highest level reached are never reduced by this.
 */
export type RewardsStanding = { xp: string; historicalXp: string; pausedXp: string; backed: Set<string> }

export async function readRewardsStanding(tx: TransactionPort, store: string): Promise<RewardsStanding> {
  const historicalXp = BigInt(await readRewardsXpBalance(tx, store))
  const medals = await tx.query<{ code: string; unbackedSince: string | null }>(
    `SELECT "code","unbackedSince" FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store AND "status"='EARNED'`, { store })
  const paused = medals.filter(m => m.unbackedSince).map(m => `ach:${m.code}`.slice(0, 36))
  let pausedXp = 0n

  if (paused.length) {
    const [row] = await tx.query<{ total: string }>(`SELECT CAST(COALESCE(SUM("delta"),0) AS TEXT) AS "total" FROM ${tx.table('rewards_xp_ledger')}
      WHERE "idStore"=:store AND "challengeId" IN (:paused)`, { store, paused })

    pausedXp = BigInt(row.total)
  }
  const xp = historicalXp - pausedXp

  return {
    xp: (xp < 0n ? 0n : xp).toString(), historicalXp: historicalXp.toString(), pausedXp: pausedXp.toString(),
    backed: new Set(medals.filter(m => !m.unbackedSince).map(m => m.code))
  }
}

export class RewardsProgressService {
  constructor(
    private readonly repository: CashRepository,
    private readonly facts: RewardsProgressFacts,
    private readonly clock: () => Date = () => new Date(),
    private readonly onXpChanged?: XpChangedHook
  ) {}

  private key (challengeId: string, periodStart: string): ProgressKey {
    if (typeof challengeId !== 'string' || !challengeId.trim() || challengeId.length > 36) {
      throw new Error('REWARDS_INVALID_INPUT')
    }

    return { store: this.repository.idStore, challenge: challengeId, start: periodStart }
  }

  private async load(tx: TransactionPort, key: ProgressKey): Promise<ProgressRow | null> {
    const rows = await tx.query<ProgressRow>(`
      SELECT "challengeId","periodStart","challengeVersion","evaluatedAt","matched","explanation","xp","ledgerRevision"
      FROM ${tx.table('rewards_challenge_progress')}
      WHERE "idStore"=:store AND "challengeId"=:challenge AND "periodStart"=:start
    `, key)

    return rows[0] ?? null
  }

  async get(challengeId: string, monthKey: string): Promise<RewardsProgress | null> {
    const key = this.key(challengeId, rewardsMonth(monthKey).periodStart)
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => {
      const row = await this.load(tx, key)

      return row?.evaluatedAt ? view(row) : null
    })
  }

  async xpBalance(): Promise<string> {
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(tx => readRewardsXpBalance(tx, this.repository.idStore))
  }

  async xpHistory(limit: number = 50): Promise<RewardsXpEntry[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('REWARDS_INVALID_INPUT')
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(tx => tx.query<RewardsXpEntry>(`
      SELECT "id","challengeId","challengeVersion","periodStart","revision","delta","actorId","createdAt"
      FROM ${tx.table('rewards_xp_ledger')} WHERE "idStore"=:store
      ORDER BY "createdAt" DESC,"revision" DESC,"id" DESC LIMIT :limit
    `, { store: this.repository.idStore, limit }))
  }

  /** Reconcile one closed monthly cohort against server-side facts, including late confirmed refunds. */
  async reconcile(challengeId: string, monthKey: string, actorId: string): Promise<RewardsProgress> {
    const period = rewardsMonth(monthKey)
    const key = this.key(challengeId, period.periodStart)

    if (!actorId || actorId.length > 100) throw new Error('REWARDS_INVALID_INPUT')
    if (this.clock().toISOString() < period.endAt) throw new Error('REWARDS_PERIOD_NOT_CLOSED')

    return this.repository.transaction(async tx => {
      // The SQLite write transaction serializes concurrent reconciliations.
      // Read the financial facts in that same transaction before updating the progress.
      await tx.exec(`
        INSERT INTO ${tx.table('rewards_challenge_progress')} ("idStore","challengeId","periodStart")
        VALUES (:store,:challenge,:start)
        ON CONFLICT ("idStore","challengeId","periodStart") DO UPDATE SET "periodStart"=EXCLUDED."periodStart"
      `, key)

      const previous = await this.load(tx, key)

      if (!previous) throw new Error('REWARDS_PROGRESS_MISSING')
      const versionFilter = previous.challengeVersion == null ? '"publishedAt" <= :start' : '"version" = :pinned'
      const [version] = await tx.query<{ version: number; rule: string; xp: number }>(`
        SELECT "version","rule","xp" FROM ${tx.table('rewards_challenge_versions')}
        WHERE "idStore"=:store AND "challengeId"=:challenge
          AND ${versionFilter}
        ORDER BY "version" DESC LIMIT 1
      `, { ...key, pinned: previous.challengeVersion })

      if (!version) throw new Error('REWARDS_VERSION_NOT_FOUND')
      validateXp(version.xp)

      const evaluatedAt = this.clock().toISOString()
      const cohort = await this.facts.cohort({ startAt: period.periodStart, endAt: period.endAt }, tx)
      const snapshot = salesMetricSnapshot(cohort, period.periodStart, period.endAt, evaluatedAt)
      const result = evaluateRewardRule(JSON.parse(version.rule), SALES_METRICS, condition => readSalesMetric(snapshot, condition))

      if (result.matched === null) throw new Error('REWARDS_METRICS_UNAVAILABLE')

      const xp = result.matched ? version.xp : 0
      const delta = xp - previous.xp
      const revision = previous.ledgerRevision + (delta === 0 ? 0 : 1)
      const progress = {
        challengeId, periodStart: period.periodStart, challengeVersion: version.version,
        evaluatedAt, matched: result.matched, explanation: JSON.stringify(result.explanation), xp
      }
      const params = { ...key, ...progress, revision, delta, actorId }

      if (delta !== 0) {
        await tx.exec(`
          INSERT INTO ${tx.table('rewards_xp_ledger')}
            ("id","idStore","challengeId","periodStart","revision","challengeVersion","delta","actorId","createdAt")
          VALUES (:id,:store,:challenge,:start,:revision,:challengeVersion,:delta,:actorId,:evaluatedAt)
        `, { ...params, id: randomUUID() })
        await this.onXpChanged?.(tx, { reason: delta > 0 ? 'CHALLENGE_XP' : 'CHALLENGE_COMPENSATION', causeRef: `challenge:${challengeId}:${period.periodStart}:${revision}`, actorId })
      }
      await tx.exec(`
        UPDATE ${tx.table('rewards_challenge_progress')}
        SET "challengeVersion"=:challengeVersion,"evaluatedAt"=:evaluatedAt,"matched"=:matched,
            "explanation"=:explanation,"xp"=:xp,"ledgerRevision"=:revision
        WHERE "idStore"=:store AND "challengeId"=:challenge AND "periodStart"=:start
      `, params)

      return progress
    })
  }
}
