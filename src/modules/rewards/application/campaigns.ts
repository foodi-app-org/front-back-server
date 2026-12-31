import { createHash, randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { bogotaMonthKey } from '../domain/monthly-period'
import { RewardsCoinWallet } from './coin-wallet'

export type BudgetPeriod = 'TOTAL' | 'MONTHLY'
export type Budget = {
  id: string; name: string; capCoins: number; period: BudgetPeriod; status: 'ACTIVE' | 'CLOSED'
  createdBy: string; createdAt: string; closedBy: string | null; closedAt: string | null
  usedCoins: number; reservedCoins: number; periodKey: string
}
export type CampaignTrigger = 'ACHIEVEMENT_EARNED' | 'LEVEL_REACHED' | 'CHALLENGE_MATCHED'
export type CampaignStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED'
export type Campaign = {
  id: string; name: string; triggerKind: CampaignTrigger; triggerRef: string; coins: number; budgetId: string
  startsAt: string; endsAt: string | null; status: CampaignStatus
  createdBy: string; createdAt: string; activatedBy: string | null; activatedAt: string | null; endedBy: string | null; endedAt: string | null
}
export type CampaignGrant = {
  campaignId: string; factKey: string; status: 'CREDITED' | 'BUDGET_EXHAUSTED' | 'REVERSED'
  coins: number; reversedCoins: number; outstandingCoins: number; ledgerSourceId: string; createdAt: string; reversedAt: string | null; reason: string | null
}
export type CampaignInput = { name: string; triggerKind: CampaignTrigger; triggerRef: string; coins: number; budgetId: string; startsAt: string; endsAt: string | null }

const MAX_COINS = 1_000_000
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const TRIGGERS: readonly CampaignTrigger[] = ['ACHIEVEMENT_EARNED', 'LEVEL_REACHED', 'CHALLENGE_MATCHED']
const SYSTEM = 'system:rewards-campaigns'
const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('REWARDS_INVALID_INPUT')

  return value.trim()
}
const coins = (value: unknown): number => {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_COINS) throw new Error('REWARDS_INVALID_COINS')

  return value as number
}
const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 40)
const periodKeyOf = (period: BudgetPeriod, at: string): string => period === 'TOTAL' ? 'TOTAL' : bogotaMonthKey(new Date(at))

type Fact = { key: string; valid: boolean; at: string }

/**
 * Coin budgets and automatic credit campaigns of the central authority.
 *
 * Integrity rules:
 * - Every write runs in one IMMEDIATE transaction that starts by locking the wallet row.
 * - A credit, its budget consumption and its campaign grant commit together; the wallet ledger
 *   unique key (type, sourceId) makes a replay a no-op.
 * - A campaign mints coins only after a second platform operator activates it.
 * - Credits come only from facts the central database owns (confirmed achievements, central
 *   level history, confirmed challenge XP); a client can never declare one.
 * - A fact that later becomes invalid is compensated with a REVERSAL entry; the balance never goes
 *   negative, the unpaid part stays as outstanding and is settled from later credits.
 */
export class RewardsCampaigns {
  private readonly wallet: RewardsCoinWallet

  constructor(private readonly repository: CashRepository, private readonly clock: () => Date = () => new Date()) {
    this.wallet = new RewardsCoinWallet(repository)
  }

  private get store(): string { return this.repository.idStore }

  private read<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  /* ------------------------------ budgets ------------------------------ */

  async createBudget(actorId: string, requestKey: string, name: string, capCoins: number, period: BudgetPeriod): Promise<Budget> {
    actorId = text(actorId, 100); requestKey = text(requestKey, 100); name = text(name, 120)
    coins(capCoins)
    if (period !== 'TOTAL' && period !== 'MONTHLY') throw new Error('REWARDS_INVALID_INPUT')
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      await tx.exec(`INSERT INTO ${tx.table('rewards_budgets')} ("idStore","id","requestKey","name","capCoins","period","status","createdBy","createdAt")
        VALUES (:store,:id,:requestKey,:name,:capCoins,:period,'ACTIVE',:actorId,:now) ON CONFLICT ("idStore","requestKey") DO NOTHING`,
      { store: this.store, id: randomUUID(), requestKey, name, capCoins, period, actorId, now })
      const [row] = await tx.query<Budget>(`SELECT * FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store AND "requestKey"=:requestKey`, { store: this.store, requestKey })

      if (!row || row.name !== name || Number(row.capCoins) !== capCoins || row.period !== period || row.createdBy !== actorId) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

      return this.withUsage(tx, row, now)
    })
  }

  async closeBudget(actorId: string, id: string): Promise<boolean> {
    actorId = text(actorId, 100); id = text(id, 36)

    return this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      const [row] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id })

      if (!row) throw new Error('REWARDS_BUDGET_NOT_FOUND')
      if (row.status === 'CLOSED') return true
      await tx.exec(`UPDATE ${tx.table('rewards_budgets')} SET "status"='CLOSED',"closedBy"=:actorId,"closedAt"=:now WHERE "idStore"=:store AND "id"=:id`,
        { store: this.store, id, actorId, now: this.clock().toISOString() })

      return true
    })
  }

  budgets(): Promise<Budget[]> {
    const now = this.clock().toISOString()

    return this.read(async tx => {
      const rows = await tx.query<Budget>(`SELECT * FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store ORDER BY "createdAt" DESC,"id" LIMIT 100`, { store: this.store })

      return Promise.all(rows.map(row => this.withUsage(tx, row, now)))
    })
  }

  private async withUsage(tx: TransactionPort, row: Budget, at: string): Promise<Budget> {
    const periodKey = periodKeyOf(row.period, at)
    const [usage] = await tx.query<{ used: number | null; reserved: number | null }>(`SELECT
        SUM(CASE WHEN "status"='CONSUMED' THEN "amount" ELSE 0 END) AS "used",
        SUM(CASE WHEN "status"='RESERVED' THEN "amount" ELSE 0 END) AS "reserved"
      FROM ${tx.table('rewards_budget_holds')} WHERE "idStore"=:store AND "budgetId"=:id AND "periodKey"=:periodKey`, { store: this.store, id: row.id, periodKey })

    return {
      id: row.id, name: row.name, capCoins: Number(row.capCoins), period: row.period, status: row.status,
      createdBy: row.createdBy, createdAt: row.createdAt, closedBy: row.closedBy ?? null, closedAt: row.closedAt ?? null,
      usedCoins: Number(usage?.used ?? 0), reservedCoins: Number(usage?.reserved ?? 0), periodKey
    }
  }

  /** Reserves `amount` for `sourceId`; idempotent per source. Returns false when the budget cannot cover it. */
  private async reserve(tx: TransactionPort, budgetId: string, sourceId: string, amount: number, at: string): Promise<boolean> {
    const [existing] = await tx.query<{ status: string; amount: number }>(`SELECT "status","amount" FROM ${tx.table('rewards_budget_holds')}
      WHERE "idStore"=:store AND "budgetId"=:budgetId AND "sourceId"=:sourceId`, { store: this.store, budgetId, sourceId })

    if (existing) {
      if (Number(existing.amount) !== amount) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

      return existing.status === 'RESERVED' || existing.status === 'CONSUMED'
    }
    const [budget] = await tx.query<Budget>(`SELECT * FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store AND "id"=:budgetId`, { store: this.store, budgetId })

    if (!budget || budget.status !== 'ACTIVE') return false
    const usage = await this.withUsage(tx, budget, at)

    if (usage.usedCoins + usage.reservedCoins + amount > usage.capCoins) return false
    await tx.exec(`INSERT INTO ${tx.table('rewards_budget_holds')} ("idStore","budgetId","sourceId","periodKey","amount","status","reservedAt")
      VALUES (:store,:budgetId,:sourceId,:periodKey,:amount,'RESERVED',:at)`, { store: this.store, budgetId, sourceId, periodKey: usage.periodKey, amount, at })

    return true
  }

  private async settleHold(tx: TransactionPort, budgetId: string, sourceId: string, status: 'CONSUMED' | 'RELEASED' | 'REVERSED', at: string, reason: string | null = null): Promise<void> {
    const column = status === 'CONSUMED' ? 'consumedAt' : 'releasedAt'
    const from = status === 'REVERSED' ? 'CONSUMED' : 'RESERVED'

    await tx.exec(`UPDATE ${tx.table('rewards_budget_holds')} SET "status"=:status,"${column}"=:at,"reason"=COALESCE(:reason,"reason")
      WHERE "idStore"=:store AND "budgetId"=:budgetId AND "sourceId"=:sourceId AND "status"=:from`, { store: this.store, budgetId, sourceId, status, at, reason, from })
  }

  /* ----------------------------- campaigns ----------------------------- */

  async createCampaign(actorId: string, requestKey: string, input: CampaignInput): Promise<Campaign> {
    actorId = text(actorId, 100); requestKey = text(requestKey, 100)
    const name = text(input.name, 120)

    if (!TRIGGERS.includes(input.triggerKind)) throw new Error('REWARDS_INVALID_INPUT')
    const triggerRef = text(input.triggerRef, 80)

    coins(input.coins)
    const budgetId = text(input.budgetId, 36)

    if (!ISO.test(input.startsAt) || (input.endsAt !== null && (!ISO.test(input.endsAt) || input.endsAt <= input.startsAt))) throw new Error('REWARDS_INVALID_WINDOW')
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      const [budget] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store AND "id"=:budgetId`, { store: this.store, budgetId })

      if (!budget || budget.status !== 'ACTIVE') throw new Error('REWARDS_BUDGET_NOT_FOUND')
      await this.assertTrigger(tx, input.triggerKind, triggerRef)
      await tx.exec(`INSERT INTO ${tx.table('rewards_campaigns')}
          ("idStore","id","requestKey","name","triggerKind","triggerRef","coins","budgetId","startsAt","endsAt","status","createdBy","createdAt")
        VALUES (:store,:id,:requestKey,:name,:triggerKind,:triggerRef,:coins,:budgetId,:startsAt,:endsAt,'DRAFT',:actorId,:now)
        ON CONFLICT ("idStore","requestKey") DO NOTHING`, {
        store: this.store, id: randomUUID(), requestKey, name, triggerKind: input.triggerKind, triggerRef, coins: input.coins, budgetId,
        startsAt: input.startsAt, endsAt: input.endsAt, actorId, now
      })
      const [row] = await tx.query<Campaign>(`SELECT * FROM ${tx.table('rewards_campaigns')} WHERE "idStore"=:store AND "requestKey"=:requestKey`, { store: this.store, requestKey })

      if (!row || row.name !== name || row.triggerKind !== input.triggerKind || row.triggerRef !== triggerRef || Number(row.coins) !== input.coins ||
        row.budgetId !== budgetId || row.startsAt !== input.startsAt || (row.endsAt ?? null) !== input.endsAt || row.createdBy !== actorId) {
        throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')
      }

      return this.normalize(row)
    })
  }

  private async assertTrigger(tx: TransactionPort, kind: CampaignTrigger, ref: string): Promise<void> {
    if (kind === 'CHALLENGE_MATCHED') {
      const rows = await tx.query(`SELECT "id" FROM ${tx.table('rewards_challenges')} WHERE "idStore"=:store AND "id"=:ref`, { store: this.store, ref })

      if (!rows.length) throw new Error('REWARDS_CAMPAIGN_TRIGGER_UNKNOWN')

      return
    }
    const [program] = await tx.query<{ definitionJson: string }>(`SELECT "definitionJson" FROM ${tx.table('rewards_program_versions')}
      WHERE "idStore"=:store ORDER BY "version" DESC LIMIT 1`, { store: this.store })
    const definition = program ? JSON.parse(program.definitionJson) as { levels: Array<{ code: string }>; achievements: Array<{ code: string; status: string }> } : null
    const known = kind === 'LEVEL_REACHED'
      ? definition?.levels.some(l => l.code === ref)
      : definition?.achievements.some(a => a.code === ref && a.status === 'ACTIVE')

    if (!known) throw new Error('REWARDS_CAMPAIGN_TRIGGER_UNKNOWN')
  }

  /** Four-eyes: the operator who created a campaign cannot activate it. */
  async activate(actorId: string, id: string): Promise<Campaign> {
    return this.transition(actorId, id, async (tx, row, now) => {
      if (row.status === 'ACTIVE') return row
      if (row.status !== 'DRAFT' && row.status !== 'PAUSED') throw new Error('REWARDS_CAMPAIGN_STATE')
      if (row.status === 'DRAFT' && row.createdBy === actorId) throw new Error('REWARDS_SELF_APPROVAL')
      const [budget] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_budgets')} WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id: row.budgetId })

      if (budget?.status !== 'ACTIVE') throw new Error('REWARDS_BUDGET_NOT_FOUND')
      await tx.exec(`UPDATE ${tx.table('rewards_campaigns')} SET "status"='ACTIVE',
          "activatedBy"=COALESCE("activatedBy",:actorId),"activatedAt"=COALESCE("activatedAt",:now)
        WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id, actorId, now })

      return { ...row, status: 'ACTIVE', activatedBy: row.activatedBy ?? actorId, activatedAt: row.activatedAt ?? now }
    })
  }

  async pause(actorId: string, id: string): Promise<Campaign> {
    return this.transition(actorId, id, async (tx, row) => {
      if (row.status === 'PAUSED') return row
      if (row.status !== 'ACTIVE') throw new Error('REWARDS_CAMPAIGN_STATE')
      await tx.exec(`UPDATE ${tx.table('rewards_campaigns')} SET "status"='PAUSED' WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id })

      return { ...row, status: 'PAUSED' }
    })
  }

  /** Ending stops new credits; compensation of credits already granted keeps running. */
  async end(actorId: string, id: string): Promise<Campaign> {
    return this.transition(actorId, id, async (tx, row, now) => {
      if (row.status === 'ENDED') return row
      await tx.exec(`UPDATE ${tx.table('rewards_campaigns')} SET "status"='ENDED',"endedBy"=:actorId,"endedAt"=:now WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id, actorId, now })

      return { ...row, status: 'ENDED', endedBy: actorId, endedAt: now }
    })
  }

  private async transition(actorId: string, id: string, work: (tx: TransactionPort, row: Campaign, now: string) => Promise<Campaign>): Promise<Campaign> {
    actorId = text(actorId, 100); id = text(id, 36)
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      const [row] = await tx.query<Campaign>(`SELECT * FROM ${tx.table('rewards_campaigns')} WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id })

      if (!row) throw new Error('REWARDS_CAMPAIGN_NOT_FOUND')

      return work(tx, this.normalize(row), now)
    })
  }

  private normalize(row: Campaign): Campaign {
    return { ...row, coins: Number(row.coins), endsAt: row.endsAt ?? null, activatedBy: row.activatedBy ?? null, activatedAt: row.activatedAt ?? null, endedBy: row.endedBy ?? null, endedAt: row.endedAt ?? null }
  }

  campaigns(): Promise<Campaign[]> {
    return this.read(async tx => (await tx.query<Campaign>(`SELECT * FROM ${tx.table('rewards_campaigns')} WHERE "idStore"=:store ORDER BY "createdAt" DESC,"id" LIMIT 100`, { store: this.store })).map(r => this.normalize(r)))
  }

  grants(campaignId?: string): Promise<CampaignGrant[]> {
    return this.read(tx => tx.query<CampaignGrant>(`SELECT * FROM ${tx.table('rewards_campaign_grants')}
      WHERE "idStore"=:store AND (:campaignId IS NULL OR "campaignId"=:campaignId) ORDER BY "createdAt" DESC LIMIT 200`, { store: this.store, campaignId: campaignId ?? null }))
  }

  /* ------------------------------ facts ------------------------------- */

  private async facts(tx: TransactionPort, c: Campaign): Promise<Fact[]> {
    if (c.triggerKind === 'ACHIEVEMENT_EARNED') {
      const rows = await tx.query<{ status: string; earnedAt: string | null; confirmation: string | null; unbackedSince: string | null }>(`SELECT "status","earnedAt","confirmation","unbackedSince"
        FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store AND "code"=:code`, { store: this.store, code: c.triggerRef })

      return rows.filter(r => r.earnedAt).map(r => ({ key: `achievement:${c.triggerRef}`, at: r.earnedAt as string, valid: r.status === 'EARNED' && r.confirmation === 'CENTRAL' && !r.unbackedSince }))
    }
    if (c.triggerKind === 'LEVEL_REACHED') {
      // First time the store reached the level at the authority; a later descent does not take it back.
      const [row] = await tx.query<{ occurredAt: string }>(`SELECT MIN("occurredAt") AS "occurredAt" FROM ${tx.table('rewards_level_history')}
        WHERE "idStore"=:store AND "toLevel"=:code AND "direction"='UP' AND "occurredAt">=:from`, { store: this.store, code: c.triggerRef, from: c.startsAt })

      return row?.occurredAt ? [{ key: `level:${c.triggerRef}`, at: row.occurredAt, valid: true }] : []
    }
    const rows = await tx.query<{ periodStart: string; total: number; firstAt: string }>(`SELECT "periodStart",SUM("delta") AS "total",MIN("createdAt") AS "firstAt"
      FROM ${tx.table('rewards_xp_ledger')} WHERE "idStore"=:store AND "challengeId"=:id GROUP BY "periodStart"`, { store: this.store, id: c.triggerRef })

    return rows.map(r => ({ key: `challenge:${c.triggerRef}:${r.periodStart}`, at: r.firstAt, valid: Number(r.total) > 0 }))
  }

  private inWindow(c: Campaign, at: string): boolean {
    return at >= c.startsAt && (c.endsAt === null || at < c.endsAt) && (c.activatedAt !== null && (c.endedAt === null || at < c.endedAt))
  }

  /**
   * One pass: credits new valid facts of active campaigns and compensates credited facts that are
   * no longer valid. Safe to run concurrently or repeatedly.
   */
  async run(): Promise<{ credited: number; reversed: number; exhausted: number }> {
    const result = { credited: 0, reversed: 0, exhausted: 0 }
    const all = await this.campaigns()

    for (const campaign of all) {
      if (campaign.status === 'DRAFT') continue
      await this.repository.transaction(async tx => {
        let balance = await this.wallet.lockBalance(tx)
        const [fresh] = await tx.query<Campaign>(`SELECT * FROM ${tx.table('rewards_campaigns')} WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id: campaign.id })
        const c = this.normalize(fresh)
        const now = this.clock().toISOString()
        const existing = new Map((await tx.query<CampaignGrant>(`SELECT * FROM ${tx.table('rewards_campaign_grants')} WHERE "idStore"=:store AND "campaignId"=:id`,
          { store: this.store, id: c.id })).map(g => [g.factKey, g]))

        for (const fact of await this.facts(tx, c)) {
          const grant = existing.get(fact.key)

          if (!grant && fact.valid && c.status === 'ACTIVE' && this.inWindow(c, fact.at)) {
            const hash = digest(`${c.id}:${fact.key}`)
            const ledgerSourceId = `cmp:${hash}`
            const reserved = await this.reserve(tx, c.budgetId, ledgerSourceId, c.coins, now)

            if (!reserved) {
              await this.recordGrant(tx, c, fact.key, 'BUDGET_EXHAUSTED', 0, ledgerSourceId, now, 'BUDGET_EXHAUSTED')
              result.exhausted++
              continue
            }
            await this.wallet.post(tx, balance, { type: 'CAMPAIGN', sourceId: ledgerSourceId, delta: c.coins, actorId: SYSTEM, reason: `${c.name}`.slice(0, 200) })
            balance += c.coins
            await this.settleHold(tx, c.budgetId, ledgerSourceId, 'CONSUMED', now)
            await this.recordGrant(tx, c, fact.key, 'CREDITED', c.coins, ledgerSourceId, now, null)
            result.credited++
          } else if (grant?.status === 'CREDITED' && !fact.valid) {
            balance = await this.reverse(tx, c, grant, balance, now, 'FACT_REVOKED')
            result.reversed++
          }
        }
        balance = await this.settleOutstanding(tx, balance, now)
      })
    }

    return result
  }

  private async recordGrant(tx: TransactionPort, c: Campaign, factKey: string, status: CampaignGrant['status'], amount: number, ledgerSourceId: string, now: string, reason: string | null): Promise<void> {
    await tx.exec(`INSERT INTO ${tx.table('rewards_campaign_grants')}
        ("idStore","campaignId","factKey","status","coins","reversedCoins","outstandingCoins","ledgerSourceId","createdAt","reason")
      VALUES (:store,:campaignId,:factKey,:status,:amount,0,0,:ledgerSourceId,:now,:reason) ON CONFLICT DO NOTHING`,
    { store: this.store, campaignId: c.id, factKey, status, amount, ledgerSourceId, now, reason })
  }

  /** Debits what the balance allows; the rest stays outstanding. The budget is returned only when fully reversed. */
  private async reverse(tx: TransactionPort, c: Campaign, grant: CampaignGrant, balance: number, now: string, reason: string): Promise<number> {
    const amount = Number(grant.coins)
    const debit = Math.min(Math.max(balance, 0), amount)

    if (debit > 0) {
      await this.wallet.post(tx, balance, { type: 'REVERSAL', sourceId: `cmr:${digest(grant.ledgerSourceId)}:0`, delta: -debit, actorId: SYSTEM, reason })
    }
    const outstanding = amount - debit

    await tx.exec(`UPDATE ${tx.table('rewards_campaign_grants')} SET "status"='REVERSED',"reversedCoins"=:debit,"outstandingCoins"=:outstanding,"reversedAt"=:now,"reason"=:reason
      WHERE "idStore"=:store AND "campaignId"=:campaignId AND "factKey"=:factKey AND "status"='CREDITED'`,
    { store: this.store, campaignId: c.id, factKey: grant.factKey, debit, outstanding, now, reason })
    if (outstanding === 0) await this.settleHold(tx, c.budgetId, grant.ledgerSourceId, 'REVERSED', now, reason)

    return balance - debit
  }

  private async settleOutstanding(tx: TransactionPort, balance: number, now: string): Promise<number> {
    if (balance <= 0) return balance
    const pending = await tx.query<CampaignGrant & { budgetId: string }>(`SELECT g.*, c."budgetId" FROM ${tx.table('rewards_campaign_grants')} g
      JOIN ${tx.table('rewards_campaigns')} c ON c."idStore"=g."idStore" AND c."id"=g."campaignId"
      WHERE g."idStore"=:store AND g."outstandingCoins">0 ORDER BY g."reversedAt",g."factKey"`, { store: this.store })

    for (const g of pending) {
      if (balance <= 0) break
      const debit = Math.min(balance, Number(g.outstandingCoins))

      // The suffix is the amount already reversed, which strictly grows: every partial settlement has its own ledger key.
      await this.wallet.post(tx, balance, { type: 'REVERSAL', sourceId: `cmr:${digest(g.ledgerSourceId)}:${g.reversedCoins}`, delta: -debit, actorId: SYSTEM, reason: 'OUTSTANDING_SETTLED' })
      balance -= debit
      const outstanding = Number(g.outstandingCoins) - debit

      await tx.exec(`UPDATE ${tx.table('rewards_campaign_grants')} SET "reversedCoins"=:reversed,"outstandingCoins"=:outstanding
        WHERE "idStore"=:store AND "campaignId"=:campaignId AND "factKey"=:factKey AND "outstandingCoins"=:previous`,
      { store: this.store, campaignId: g.campaignId, factKey: g.factKey, reversed: Number(g.reversedCoins) + debit, outstanding, previous: Number(g.outstandingCoins) })
      if (outstanding === 0) await this.settleHold(tx, g.budgetId, g.ledgerSourceId, 'REVERSED', now, 'OUTSTANDING_SETTLED')
    }

    return balance
  }
}
