/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { QueryTypes, Sequelize } from 'sequelize'
import { getTenantName } from '@shared/utils/tenant.utils'

import { up as migrateChallenges } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateWallet } from '../infrastructure/db/sequelize/migrations/ddl/20261204160000-rewards-wallet'
import { up as migrateSync } from '../infrastructure/db/sequelize/migrations/ddl/20261205150000-rewards-sync'
import { up as migrateProgram } from '../infrastructure/db/sequelize/migrations/ddl/20261205170000-rewards-program'
import { down as dropCampaigns,up as migrateCampaigns } from '../infrastructure/db/sequelize/migrations/ddl/20261205190000-rewards-campaigns'
import { up as migrateEligibility } from '../infrastructure/db/sequelize/migrations/ddl/20261205210000-rewards-eligibility'
import { createRewardsRepository } from '../infrastructure/sqlite-repository'
import { RewardsCampaigns } from './campaigns'
import { RewardsCoinWallet } from './coin-wallet'
import {
 type DeliveryOutcome, type DeliveryProvider, type DeliveryRequest,RewardsDeliveries
} from './deliveries'
import { profileView } from './profile-view'
import { RewardsProgramService } from './program-service'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

const A = 'store-a'
const B = 'store-b'
const T = (store: string, table: string) => `"${getTenantName(store)}.${table}"`
const START = '2026-12-01T05:00:00.000Z'

async function tenant(db: Sequelize, store: string): Promise<void> {
  const qi = db.getQueryInterface()
  const schema = getTenantName(store)

  await migrateChallenges(qi, schema)
  await migrateProgress(qi, schema)
  await migrateWallet(qi, schema)
  await migrateSync(qi, schema)
  await migrateProgram(qi, schema)
  await migrateEligibility(qi, schema)
  await migrateCampaigns(qi, schema)
}

class FakeProvider implements DeliveryProvider {
  readonly name = 'fake'

  submits: DeliveryRequest[] = []

  checks: string[] = []

  submitResult: Array<DeliveryOutcome | Error> = []

  checkResult: Array<DeliveryOutcome | Error> = []

  async submit(request: DeliveryRequest): Promise<DeliveryOutcome> {
    this.submits.push(request)
    const next = this.submitResult.shift() ?? new Error('DELIVERY_NETWORK')

    if (next instanceof Error) throw next

    return next
  }

  async check(reference: string): Promise<DeliveryOutcome> {
    this.checks.push(reference)
    const next = this.checkResult.shift() ?? new Error('DELIVERY_NETWORK')

    if (next instanceof Error) throw next

    return next
  }
}

describe('Rewards campaigns, budgets and deliveries on SQLite', () => {
  let db: Sequelize
  let now: Date
  const clock = () => now
  const repo = (store = A, conn = db) => createRewardsRepository(store, conn)
  const campaigns = (store = A, conn = db) => new RewardsCampaigns(repo(store, conn), clock)
  const wallet = (store = A) => new RewardsCoinWallet(repo(store), 'fake')
  const balance = async (store = A) => wallet(store).balance()
  const rows = <R>(sql: string) => db.query(sql, { type: QueryTypes.SELECT }) as Promise<R[]>
  const earn = (code: string, confirmation = 'CENTRAL', earnedAt = '2026-12-05T10:00:00.000Z', status = 'EARNED', store = A) => db.query(
    `INSERT INTO ${T(store, 'rewards_achievements')} ("idStore","code","programVersion","status","ruleJson","xp","startedAt","earnedAt","confirmation")
     VALUES (:store,:code,1,:status,'{}',100,:earnedAt,:earnedAt,:confirmation)
     ON CONFLICT ("idStore","code") DO UPDATE SET "status"=EXCLUDED."status","confirmation"=EXCLUDED."confirmation"`,
    { replacements: { store, code, earnedAt, confirmation, status } })
  const xp = (challengeId: string, period: string, revision: number, delta: number) => db.query(
    `INSERT INTO ${T(A, 'rewards_xp_ledger')} ("id","idStore","challengeId","periodStart","revision","challengeVersion","delta","actorId","createdAt") VALUES (:id,:store,:challengeId,:period,:revision,1,:delta,'system',:at)`,
    { replacements: { id: `${challengeId}-${revision}`, store: A, challengeId, period, revision, delta, at: now.toISOString() } }).catch((e: { original?: unknown }) => { throw new Error(String(e.original ?? e)) })

  async function setupCampaign(opts: { cap?: number; period?: 'TOTAL' | 'MONTHLY'; coins?: number; kind?: 'ACHIEVEMENT_EARNED' | 'LEVEL_REACHED' | 'CHALLENGE_MATCHED'; ref?: string; key?: string; budgetId?: string } = {}) {
    const service = campaigns()
    const budget = opts.budgetId ?? (await service.createBudget('op-1', `b-${opts.key ?? 'x'}`, 'Lanzamiento', opts.cap ?? 1000, opts.period ?? 'TOTAL')).id
    const created = await service.createCampaign('op-1', `c-${opts.key ?? 'x'}`, {
      name: 'Bono primera venta', triggerKind: opts.kind ?? 'ACHIEVEMENT_EARNED', triggerRef: opts.ref ?? 'first_sale',
      coins: opts.coins ?? 100, budgetId: budget, startsAt: START, endsAt: null
    })

    await service.activate('op-2', created.id)

    return { budget, campaign: created.id }
  }

  beforeEach(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    jest.mocked(require('@shared/infrastructure/db/sequelize/sequelize.connect').default).mockReturnValue(db)
    await tenant(db, A)
    await tenant(db, B)
    now = new Date('2026-12-05T15:00:00.000Z')
    await new RewardsProgramService(repo(A), clock).ready()
    await new RewardsProgramService(repo(B), clock).ready()
  })
  afterEach(async () => { await db.close() })

  it('requires a second operator, validates the trigger and is idempotent per request key', async () => {
    const service = campaigns()
    const budget = await service.createBudget('op-1', 'b-1', 'Lanzamiento', 1000, 'TOTAL')

    expect(await service.createBudget('op-1', 'b-1', 'Lanzamiento', 1000, 'TOTAL')).toMatchObject({ id: budget.id })
    await expect(service.createBudget('op-1', 'b-1', 'Otro', 1000, 'TOTAL')).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')
    const input = { name: 'Bono', triggerKind: 'ACHIEVEMENT_EARNED' as const, triggerRef: 'first_sale', coins: 100, budgetId: budget.id, startsAt: START, endsAt: null }

    await expect(service.createCampaign('op-1', 'c-0', { ...input, triggerRef: 'visionary' })).rejects.toThrow('REWARDS_CAMPAIGN_TRIGGER_UNKNOWN')
    await expect(service.createCampaign('op-1', 'c-0', { ...input, endsAt: START })).rejects.toThrow('REWARDS_INVALID_WINDOW')
    const campaign = await service.createCampaign('op-1', 'c-1', input)

    expect(campaign.status).toBe('DRAFT')
    await expect(service.createCampaign('op-1', 'c-1', { ...input, coins: 200 })).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')

    await earn('first_sale')
    expect(await service.run()).toEqual({ credited: 0, reversed: 0, exhausted: 0 }) // draft never mints
    await expect(service.activate('op-1', campaign.id)).rejects.toThrow('REWARDS_SELF_APPROVAL')
    expect(await service.activate('op-2', campaign.id)).toMatchObject({ status: 'ACTIVE', activatedBy: 'op-2' })
    expect(await service.run()).toEqual({ credited: 1, reversed: 0, exhausted: 0 })
    expect(await balance()).toBe(100)
  })

  it('credits each centrally confirmed fact exactly once and ignores local-only or out-of-window facts', async () => {
    await setupCampaign()
    await earn('first_sale', 'LOCAL')
    expect((await campaigns().run()).credited).toBe(0)
    await earn('first_sale', 'CENTRAL')
    expect((await campaigns().run()).credited).toBe(1)
    expect((await campaigns().run()).credited).toBe(0)
    expect(await balance()).toBe(100)
    const ledger = await rows<{ type: string; delta: number }>(`SELECT "type","delta" FROM ${T(A, 'rewards_coin_ledger')}`)

    expect(ledger).toEqual([{ type: 'CAMPAIGN', delta: 100 }])
    expect(await rows(`SELECT "status","amount" FROM ${T(A, 'rewards_budget_holds')}`)).toEqual([{ status: 'CONSUMED', amount: 100 }])
    // A fact earned before the campaign window does not count.
    await db.query(`UPDATE ${T(A, 'rewards_campaigns')} SET "startsAt"='2027-01-01T05:00:00.000Z'`)
    await earn('first_steps', 'CENTRAL', '2026-12-05T11:00:00.000Z')
    expect((await campaigns().run()).credited).toBe(0)
    // Other stores are untouched.
    expect(await balance(B)).toBe(0)
  })

  it('never exceeds the budget cap and records exhausted facts without coins', async () => {
    const service = campaigns()
    const budget = await service.createBudget('op-1', 'b-cap', 'Tope', 150, 'MONTHLY')

    await setupCampaign({ budgetId: budget.id, key: 'one' })
    await setupCampaign({ budgetId: budget.id, key: 'two', kind: 'LEVEL_REACHED', ref: 'iron' })
    await earn('first_sale')
    await db.query(`INSERT INTO ${T(A, 'rewards_level_history')} ("idStore","seq","fromLevel","toLevel","fromXp","toXp","direction","programVersion","reason","causeRef","correlationId","actorId","occurredAt")
      VALUES (:store,1,'beginner','iron','0','100','UP',1,'ACHIEVEMENT_EARNED','x','x','system','2026-12-05T10:00:01.000Z')`, { replacements: { store: A } })
    expect(await service.run()).toEqual({ credited: 1, reversed: 0, exhausted: 1 })
    expect(await balance()).toBe(100)
    const [view] = (await service.budgets()).filter(b => b.id === budget.id)

    expect(view).toMatchObject({ capCoins: 150, usedCoins: 100, reservedCoins: 0, periodKey: '2026-12' })
    expect((await service.grants()).map(g => g.status).sort()).toEqual(['BUDGET_EXHAUSTED', 'CREDITED'])
    expect(await service.run()).toEqual({ credited: 0, reversed: 0, exhausted: 0 })
    await service.closeBudget('op-1', budget.id)
    await expect(service.activate('op-2', (await setupCampaign({ key: 'three' })).campaign)).resolves.toBeDefined()
  })

  it('compensates a revoked challenge credit without a negative balance and settles the rest later', async () => {
    await db.query(`INSERT INTO ${T(A, 'rewards_challenges')} ("id","idStore","name","createKey","createFingerprint","draftRule","revision","updateToken","publishedVersion","createdBy","updatedBy","createdAt","updatedAt")
      VALUES ('challenge-1',:store,'Reto','k','f','{}',1,'t',1,'op-1','op-1',:at,:at)`, { replacements: { store: A, at: now.toISOString() } })
    const { budget } = await setupCampaign({ kind: 'CHALLENGE_MATCHED', ref: 'challenge-1', coins: 100, key: 'ch' })

    await xp('challenge-1', '2026-11-01T05:00:00.000Z', 1, 50)
    expect((await campaigns().run()).credited).toBe(1)
    // The merchant spends 70 of the 100 coins before the compensation arrives.
    const item = await wallet().createCatalogItem('op-1', 'item', 'Camiseta', 70)

    await wallet().redeem('owner', item.id, 'r-1')
    expect(await balance()).toBe(30)
    await xp('challenge-1', '2026-11-01T05:00:00.000Z', 2, -50)
    expect((await campaigns().run()).reversed).toBe(1)
    expect(await balance()).toBe(0)
    expect(await rows(`SELECT "status","reversedCoins","outstandingCoins" FROM ${T(A, 'rewards_campaign_grants')}`)).toEqual([{ status: 'REVERSED', reversedCoins: 30, outstandingCoins: 70 }])
    expect(await rows(`SELECT "status" FROM ${T(A, 'rewards_budget_holds')}`)).toEqual([{ status: 'CONSUMED' }])
    // A later credit pays the outstanding part first; only then is the budget returned.
    await setupCampaign({ key: 'later', ref: 'first_sale', coins: 100, budgetId: budget })
    await earn('first_sale')
    await campaigns().run()
    expect(await balance()).toBe(30)
    expect(await rows(`SELECT "reversedCoins","outstandingCoins" FROM ${T(A, 'rewards_campaign_grants')} WHERE "status"='REVERSED'`)).toEqual([{ reversedCoins: 100, outstandingCoins: 0 }])
    expect((await rows<{ status: string }>(`SELECT "status" FROM ${T(A, 'rewards_budget_holds')} ORDER BY "reservedAt","sourceId"`)).map(r => r.status).sort()).toEqual(['CONSUMED', 'REVERSED'])
    const debits = await rows<{ delta: number }>(`SELECT "delta" FROM ${T(A, 'rewards_coin_ledger')} WHERE "type"='REVERSAL' ORDER BY "createdAt"`)

    expect(debits.map(d => d.delta)).toEqual([-30, -70])
  })

  it('credits once when two connections run the same campaign concurrently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rewards-campaigns-'))
    const file = new Sequelize({ dialect: 'sqlite', storage: join(dir, 'db.sqlite'), logging: false })
    const other = new Sequelize({ dialect: 'sqlite', storage: join(dir, 'db.sqlite'), logging: false })

    try {
      await file.query('PRAGMA journal_mode=WAL')
      await tenant(file, A)
      for (const c of [file, other]) await c.query('PRAGMA busy_timeout=5000')
      await new RewardsProgramService(repo(A, file), clock).ready()
      const service = campaigns(A, file)
      const budget = await service.createBudget('op-1', 'b', 'B', 1000, 'TOTAL')
      const created = await service.createCampaign('op-1', 'c', { name: 'C', triggerKind: 'ACHIEVEMENT_EARNED', triggerRef: 'first_sale', coins: 100, budgetId: budget.id, startsAt: START, endsAt: null })

      await service.activate('op-2', created.id)
      await file.query(`INSERT INTO ${T(A, 'rewards_achievements')} ("idStore","code","programVersion","status","ruleJson","xp","startedAt","earnedAt","confirmation")
        VALUES (:store,'first_sale',1,'EARNED','{}',100,:at,:at,'CENTRAL')`, { replacements: { store: A, at: '2026-12-05T10:00:00.000Z' } })
      const results = await Promise.all([campaigns(A, file).run(), campaigns(A, other).run()])

      expect(results.reduce((n, r) => n + r.credited, 0)).toBe(1)
      expect(await new RewardsCoinWallet(repo(A, file)).balance()).toBe(100)
    } finally {
      await other.close(); await file.close(); await rm(dir, { recursive: true, force: true })
    }
  })

  describe('external deliveries', () => {
    let provider: FakeProvider
    const deliveries = () => new RewardsDeliveries(repo(), provider, clock)
    const fund = async (amount: number) => {
      await wallet().requestGrant('op-1', `fund-${amount}`, amount, 'fondo')
      await wallet().approveGrant('op-2', `fund-${amount}`)
    }
    const redeemExternal = async (key = 'r-1') => {
      const item = await wallet().createCatalogItem('op-1', 'gift', 'Bono regalo', 50, 'EXTERNAL', 'SKU-1')

      return wallet().redeem('owner', item.id, key)
    }
    const advance = (ms: number) => { now = new Date(now.getTime() + ms) }
    const delivery = async () => (await deliveries().list())[0]

    beforeEach(() => {
      provider = new FakeProvider()
      // The wallet queues deliveries with the real clock: the runner's clock must not be behind it.
      now = new Date(Date.now() + 1_000)
    })

    it('queues with the debit, delivers with the same idempotency key and reconciles', async () => {
      await fund(100)
      const redemption = await redeemExternal()

      expect(await balance()).toBe(50)
      expect(await delivery()).toMatchObject({ status: 'QUEUED', sku: 'SKU-1', provider: 'fake' })
      provider.submitResult.push({ status: 'PENDING', reference: 'P-1' })
      expect(await deliveries().run()).toMatchObject({ pending: 1 })
      expect(provider.submits).toEqual([{ idempotencyKey: redemption.id, merchantId: A, redemptionId: redemption.id, sku: 'SKU-1' }])
      await expect(wallet().resolve('op-1', redemption.id, 'CANCELLED', 'manual')).rejects.toThrow('REWARDS_DELIVERY_IN_PROGRESS')
      expect((await deliveries().run()).pending).toBe(0) // not due yet
      advance(60_000)
      provider.checkResult.push({ status: 'DELIVERED', reference: 'P-1' })
      expect(await deliveries().run()).toMatchObject({ delivered: 1 })
      expect((await wallet().redemptions())[0]).toMatchObject({ status: 'FULFILLED', resolutionReference: 'P-1', resolvedBy: 'system:rewards-delivery' })
      advance(61_000)
      provider.checkResult.push({ status: 'DELIVERED', reference: 'P-1' })
      expect(await deliveries().run()).toMatchObject({ reconciled: 1 })
      expect((await delivery()).reconciledAt).not.toBeNull()
      expect(await balance()).toBe(50)
    })

    it('resubmits with the same key after a crash between the provider call and the commit', async () => {
      await fund(100)
      const redemption = await redeemExternal()

      // Lease taken, process dies before applying the outcome.
      await db.query(`UPDATE ${T(A, 'rewards_deliveries')} SET "status"='SUBMITTING',"attempts"=1,"nextAttemptAt"=:lease`, { replacements: { lease: new Date(now.getTime() + 120_000).toISOString() } })
      expect((await deliveries().run()).delivered).toBe(0)
      advance(121_000)
      provider.submitResult.push({ status: 'DELIVERED', reference: 'P-9' })
      expect((await deliveries().run()).delivered).toBe(1)
      expect(provider.submits.map(s => s.idempotencyKey)).toEqual([redemption.id])
    })

    it('fails after a rejection or repeated transport errors; retry or cancel with refund', async () => {
      await fund(100)
      const redemption = await redeemExternal()

      provider.submitResult.push({ status: 'REJECTED', reference: null, reason: 'SKU agotado' })
      expect((await deliveries().run()).failed).toBe(1)
      expect(await delivery()).toMatchObject({ status: 'FAILED', lastError: 'REJECTED:SKU agotado' })
      expect(await deliveries().retry('op-1', redemption.id)).toBe(true)
      for (let attempt = 1; attempt <= 8; attempt++) {
        await deliveries().run()
        advance(60 * 60_000)
      }
      expect(await delivery()).toMatchObject({ status: 'FAILED', lastError: 'DELIVERY_NETWORK' })
      await wallet().resolve('op-1', redemption.id, 'CANCELLED', 'sin stock')
      expect(await delivery()).toMatchObject({ status: 'CANCELLED' })
      expect(await balance()).toBe(100)
      expect((await deliveries().run()).delivered).toBe(0)
    })
  })

  it('stores the level confirmed by the central authority', async () => {
    const service = new RewardsProgramService(repo(), clock)

    await earn('first_sale')
    await xp('ach:first_sale', 'lifetime', 1, 100)
    const status = await service.read(tx => service.centralStatus(tx))

    expect(status.level).toEqual({ code: 'iron', xp: '100' })
    const local = new RewardsProgramService(repo(B), clock)

    expect(await local.applyCentral({ program: null, confirmed: [], level: status.level })).toMatchObject({ level: 'iron' })
    expect(await local.applyCentral({ program: null, confirmed: [], level: { code: 'unknown', xp: '1' } })).toMatchObject({ level: null })
    const view = profileView(B, await local.read(tx => local.snapshot(tx)), { status: 'SYNCED', pending: 0, quarantined: 0, capturedThrough: null })

    expect(view).toMatchObject({ level: { code: 'beginner' }, confirmedLevel: { code: 'iron' }, confirmedXp: '100' })
  })

  it('rolls back its tables and columns', async () => {
    await dropCampaigns(db.getQueryInterface(), getTenantName(A))
    const tables = await rows<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '${getTenantName(A)}.rewards_%'`)

    expect(tables.map(t => t.name).filter(n => /budget|campaign|deliver/.test(n))).toEqual([])
    const columns = await rows<{ name: string }>(`PRAGMA table_info("${getTenantName(A)}.rewards_profiles")`)

    expect(columns.map(c => c.name)).not.toContain('confirmedLevel')
  })
})
