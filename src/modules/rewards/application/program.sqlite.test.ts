/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { QueryTypes, Sequelize } from 'sequelize'
import { enforceFeatureGate, registerFeatureAccessChecker } from '@shared/infrastructure/authorization/feature-gates'
import { getTenantName } from '@shared/utils/tenant.utils'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { DEFAULT_PROGRAM_V1 } from '../domain/program-seed-v1'
import { up as migrateChallenges } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateJobs } from '../infrastructure/db/sequelize/migrations/ddl/20261204150000-rewards-reconcile-jobs'
import { up as migrateSync } from '../infrastructure/db/sequelize/migrations/ddl/20261205150000-rewards-sync'
import { down as dropProgram,up as migrateProgram } from '../infrastructure/db/sequelize/migrations/ddl/20261205170000-rewards-program'
import { up as migrateEligibility } from '../infrastructure/db/sequelize/migrations/ddl/20261205210000-rewards-eligibility'
import { up as bootstrapMigration } from '../infrastructure/db/sequelize/migrations/dml/20261205170100-rewards-bootstrap'
import { up as instagramMigration } from '../infrastructure/db/sequelize/migrations/dml/20261224110000-rewards-instagram-feature'
import { LifetimeMetricsReader } from '../infrastructure/lifetime-metrics.reader'
import { createRewardsAchievementsRunner } from '../infrastructure/program.factory'
import { createRewardsRepository } from '../infrastructure/sqlite-repository'
import { profileView } from './profile-view'
import { RewardsProgramService } from './program-service'
import { auditRewards } from './rewards-audit'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

const A = 'store-a'
const B = 'store-b'
const T = (store: string, table: string) => `"${getTenantName(store)}.${table}"`
const NOT_LINKED = { status: 'NOT_LINKED' as const, pending: 0, quarantined: 0, capturedThrough: null }

async function tenant(db: Sequelize, store: string): Promise<void> {
  const qi = db.getQueryInterface()
  const schema = getTenantName(store)

  for (const statement of [
    `CREATE TABLE ${T(store, 'order_status_types')} ("idStatus" TEXT, "state" INTEGER)`,
    `CREATE TABLE ${T(store, 'sale_refunds')} ("id" TEXT, "saleId" TEXT, "idStore" TEXT, "status" TEXT, "amountMinor" INTEGER, "confirmedAt" TEXT, "cancelledAt" TEXT, "requestedAt" TEXT)`,
    `CREATE TABLE ${T(store, 'sale_refund_items')} ("refundId" TEXT, "quantity" INTEGER)`,
    `CREATE TABLE ${T(store, 'product_models')} ("pId" TEXT, "pState" INTEGER, "ProBarCode" TEXT, "updatedAt" TEXT)`,
    `CREATE TABLE ${T(store, 'employees')} ("eId" TEXT, "idStore" TEXT, "status" TEXT, "eState" INTEGER, "updatedAt" TEXT, "idUser" TEXT)`,
    `CREATE TABLE ${T(store, 'cash_sessions')} ("id" TEXT, "idStore" TEXT, "status" TEXT, "varianceMinor" INTEGER)`,
    `INSERT INTO ${T(store, 'order_status_types')} VALUES ('concluded',4),('rejected',5),('open',1)`
  ]) await db.query(statement)
  await migrateChallenges(qi, schema)
  await migrateProgress(qi, schema)
  await migrateJobs(qi, schema)
  await migrateSync(qi, schema)
  await migrateProgram(qi, schema)
  await migrateEligibility(qi, schema)
  await saleHistorySchema(db, schema)
}

const sale = (db: Sequelize, store: string, id: string, status: string, createdAt: string, amount = 100) =>
  insertSales(db, getTenantName(store), [{ id, status, createdAt, netTotal: amount }])

describe('Rewards default program on SQLite', () => {
  let db: Sequelize
  let now: Date
  const clock = () => now
  const service = (store = A) => new RewardsProgramService(createRewardsRepository(store, db), clock)
  const evaluate = (store = A) => createRewardsAchievementsRunner(store, createRewardsRepository(store, db), false).run(true)
  const view = async (store = A) => { const s = service(store)

 await s.ready()

 return profileView(store, await s.read(tx => s.snapshot(tx)), NOT_LINKED) }

  beforeEach(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    jest.mocked(require('@shared/infrastructure/db/sequelize/sequelize.connect').default).mockReturnValue(db)
    await db.query('CREATE TABLE "public.stores" ("idStore" TEXT, "createdAt" TEXT, "id" TEXT)')
    await db.query('CREATE TABLE "public.whatsapp_sessions" ("id" TEXT, "idStore" TEXT, "status" TEXT)')
    await db.query('INSERT INTO "public.stores" VALUES (\'store-a\',\'2026-12-01 05:00:00.000 +00:00\',\'owner-a\'),(\'store-b\',\'2026-01-01 05:00:00.000 +00:00\',\'owner-b\')')
    await tenant(db, A)
    await tenant(db, B)
    now = new Date('2026-12-05T15:00:00.000Z')
    jest.useFakeTimers({ now, doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask'] })
  })
  afterEach(async () => { jest.useRealTimers(); registerFeatureAccessChecker(null); await db.close() })

  it('bootstraps a new store with the default program, no XP and locked features', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A)) // retry is a no-op
    const profile = await view()

    expect(profile).toMatchObject({ programVersion: 1, xp: '0', level: { code: 'beginner', state: 'CURRENT' }, next: { code: 'iron' }, remainingXp: '100', missingRequirements: ['Primera venta'] })
    expect(profile.levels.map(l => [l.name, l.minXp])).toEqual(DEFAULT_PROGRAM_V1.levels.map(l => [l.name, l.minXp]))
    expect(profile.features.map(f => [f.key, f.state])).toEqual([['whatsapp.access', 'LOCKED'], ['employees.invite', 'LOCKED']])
    expect(profile.achievements.find(a => a.code === 'visionary')?.state).toBe('DRAFT')
    expect(profile.achievements.find(a => a.code === 'connected')?.state).toBe('LOCKED')
    const rows = await db.query(`SELECT COUNT(*) AS n FROM ${T(A, 'rewards_profiles')}`, { type: QueryTypes.SELECT }) as Array<{ n: number }>

    expect(rows[0].n).toBe(1)
  })

  it('does not count pending, unpaid cancelled or fully refunded sales, then awards the first sale exactly once', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'open-1', 'open', '2026-12-05 10:00:00.000 +00:00')
    await sale(db, A, 'rejected-1', 'rejected', '2026-12-05 10:05:00.000 +00:00')
    await sale(db, A, 'refunded-1', 'concluded', '2026-12-05 10:10:00.000 +00:00')
    await db.query(`INSERT INTO ${T(A, 'sale_refunds')} VALUES ('r1','refunded-1',:store,'COMPLETED',10000,'2026-12-05T10:20:00.000Z',NULL,'2026-12-05T10:15:00.000Z')`, { replacements: { store: A } })
    expect((await evaluate())?.earned).toEqual([])
    expect((await view()).features.every(f => f.state === 'LOCKED')).toBe(true)

    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    const result = await evaluate()

    expect(result).toMatchObject({ earned: ['first_sale'], level: 'iron', levelChanged: true })
    const again = await evaluate()

    expect(again).toMatchObject({ earned: [], levelChanged: false })

    const profile = await view()

    expect(profile).toMatchObject({ xp: '100', level: { code: 'iron' }, highest: { code: 'iron' }, next: { code: 'bronze' }, remainingXp: '400' })
    // A benefit unlocked by one sale is usable but provisional until it consolidates (eligibility policy).
    expect(profile.features.map(f => [f.key, f.state, f.source])).toEqual([['whatsapp.access', 'PROVISIONAL', 'ACHIEVEMENT'], ['employees.invite', 'PROVISIONAL', 'ACHIEVEMENT']])
    expect(profile.achievements.find(a => a.code === 'first_sale')).toMatchObject({ state: 'EARNED', confirmation: 'LOCAL', xp: 100 })
    expect(profile.achievements.find(a => a.code === 'first_steps')).toMatchObject({ state: 'IN_PROGRESS', progress: '1', target: '10' })
    // WhatsApp is usable (provisional): the medal that needs it is no longer shown as locked.
    expect(profile.achievements.find(a => a.code === 'connected')?.state).not.toBe('LOCKED')
    expect(profile.notifications.map(n => n.kind).sort()).toEqual(['ACHIEVEMENT_EARNED', 'LEVEL_REACHED'])
    expect(profile.history).toEqual([expect.objectContaining({ fromLevel: 'beginner', toLevel: 'iron', direction: 'UP', fromXp: '0', toXp: '100', reason: 'ACHIEVEMENT_EARNED' })])
    const ledger = await db.query(`SELECT "challengeId","delta" FROM ${T(A, 'rewards_xp_ledger')}`, { type: QueryTypes.SELECT })

    expect(ledger).toEqual([{ challengeId: 'ach:first_sale', delta: 100 }])

    // Persistent celebration deduplication: once acknowledged it is never listed again.
    for (const n of profile.notifications) await service().acknowledge(n.id, 'owner')
    await evaluate()
    expect((await view()).notifications).toEqual([])
    await expect(service().acknowledge('missing', 'owner')).rejects.toThrow('REWARDS_NOTIFICATION_NOT_FOUND')
  })

  it('keeps the medal and XP as history after a full refund, pauses provisional benefits after the grace period and restores them with a new sale', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    // A pending refund changes nothing: only confirmed refunds count.
    await db.query(`INSERT INTO ${T(A, 'sale_refunds')} VALUES ('r1','paid-1',:store,'PENDING_EXTERNAL',10000,NULL,NULL,'2026-12-05T12:00:00.000Z')`, { replacements: { store: A } })
    await evaluate()
    expect((await view()).features.every(f => f.state === 'PROVISIONAL')).toBe(true)
    await db.query(`UPDATE ${T(A, 'sale_refunds')} SET "status"='COMPLETED',"confirmedAt"='2026-12-05T13:00:00.000Z'`)
    await evaluate()
    await evaluate() // replay: no second transition
    let profile = await view()

    // Current level follows current standing; the medal, its XP (as history) and the highest level stay.
    expect(profile).toMatchObject({ xp: '0', historicalXp: '100', pausedXp: '100', level: { code: 'beginner' }, highest: { code: 'iron' }, next: { code: 'iron' } })
    expect(profile.missingRequirements).toEqual(['Primera venta'])
    expect(profile.history[0]).toMatchObject({ fromLevel: 'iron', toLevel: 'beginner', direction: 'DOWN', reason: 'BACKING_CHANGED', fromXp: '100', toXp: '0' })
    expect(profile.achievements.find(a => a.code === 'first_sale')).toMatchObject({ state: 'EARNED', backed: false })
    expect(profile.features.map(f => f.state)).toEqual(['GRACE_PERIOD', 'GRACE_PERIOD'])
    expect(profile.features[0].graceEndsAt).toBe('2026-12-07T15:00:00.000Z')
    const context = { access: { idStore: A } } as never

    registerFeatureAccessChecker(async (store, key) => {
      const s = service(store)
      const access = await s.read(tx => s.featureAccess(tx, key))

      return ['UNLOCKED', 'PROVISIONAL', 'GRACE_PERIOD'].includes(access.state) ? { allowed: true } : { allowed: false, state: access.state }
    })
    await expect(enforceFeatureGate('inviteEmployee', context)).resolves.toBeUndefined()

    now = new Date('2026-12-07T15:00:00.000Z') // grace (48 h) over
    jest.setSystemTime(now)
    profile = await view()
    expect(profile.features.map(f => f.state)).toEqual(['RESTRICTED', 'RESTRICTED'])
    await expect(enforceFeatureGate('inviteEmployee', context)).rejects.toMatchObject({ extensions: { code: 'FEATURE_LOCKED', state: 'RESTRICTED' } })

    await sale(db, A, 'paid-2', 'concluded', '2026-12-07 14:30:00.000 +00:00')
    await evaluate()
    profile = await view()
    expect(profile.features.map(f => f.state)).toEqual(['PROVISIONAL', 'PROVISIONAL'])
    expect(profile.achievements.find(a => a.code === 'first_sale')).toMatchObject({ state: 'EARNED', backed: true })
    expect(profile).toMatchObject({ xp: '100', historicalXp: '100', pausedXp: '0', level: { code: 'iron' }, highest: { code: 'iron' } })
    expect(profile.history[0]).toMatchObject({ fromLevel: 'beginner', toLevel: 'iron', direction: 'UP', reason: 'BACKING_CHANGED' })
    const ledger = await db.query(`SELECT "delta" FROM ${T(A, 'rewards_xp_ledger')} WHERE "challengeId"='ach:first_sale'`, { type: QueryTypes.SELECT })

    expect(ledger).toEqual([{ delta: 100 }]) // XP granted once, never again
    const celebrations = await db.query(`SELECT "kind" FROM ${T(A, 'rewards_notifications')} WHERE "kind" IN ('ACHIEVEMENT_EARNED','LEVEL_REACHED')`, { type: QueryTypes.SELECT })

    expect(celebrations).toHaveLength(2) // the medal and Iron, once each: recovering Iron is not celebrated again
    const events = await db.query(`SELECT "kind","fromState","toState" FROM ${T(A, 'rewards_entitlement_events')} WHERE "featureKey"='whatsapp.access' ORDER BY "seq"`, { type: QueryTypes.SELECT })

    expect(events).toEqual([
      { kind: 'GRANTED', fromState: 'LOCKED', toState: 'PROVISIONAL' },
      { kind: 'BACKING_LOST', fromState: 'PROVISIONAL', toState: 'GRACE_PERIOD' },
      { kind: 'BACKING_RESTORED', fromState: 'RESTRICTED', toState: 'PROVISIONAL' }
    ])
  })

  it('consolidates benefits with sustained sales; later refunds no longer pause them', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 's1', 'concluded', '2026-12-04 11:00:00.000 +00:00')
    await sale(db, A, 's2', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    expect((await view()).features.every(f => f.state === 'PROVISIONAL')).toBe(true) // 2 sales: not yet
    await sale(db, A, 's3', 'concluded', '2026-12-05 12:00:00.000 +00:00')
    await evaluate()
    expect((await view()).features.every(f => f.state === 'UNLOCKED' && f.vestedAt)).toBe(true)
    for (const id of ['s1', 's2', 's3']) {
      await db.query(`INSERT INTO ${T(A, 'sale_refunds')} VALUES (:id,:sale,:store,'COMPLETED',10000,'2026-12-05T14:00:00.000Z',NULL,'2026-12-05T14:00:00.000Z')`, { replacements: { id: `r-${id}`, sale: id, store: A } })
    }
    await evaluate()
    const profile = await view()

    expect(profile.features.every(f => f.state === 'UNLOCKED')).toBe(true)
    expect(profile.achievements.find(a => a.code === 'first_sale')?.backed).toBe(false) // history, flagged
  })

  it('treats a $0 sale (100% discount) as a real sale and detects its full refund by units', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'free-1', 'concluded', '2026-12-05 11:00:00.000 +00:00', 0)
    await evaluate()
    let profile = await view()

    expect(profile.achievements.find(a => a.code === 'first_sale')?.state).toBe('EARNED')
    expect(profile.achievements.find(a => a.code === 'millionaire')?.progress).toBe('0') // no monetary progress
    expect(profile.features.every(f => f.state === 'PROVISIONAL')).toBe(true)
    // A $0 refund without returned units is not a full refund.
    await db.query(`INSERT INTO ${T(A, 'sale_refunds')} VALUES ('rz','free-1',:store,'COMPLETED',0,'2026-12-05T12:00:00.000Z',NULL,'2026-12-05T12:00:00.000Z')`, { replacements: { store: A } })
    await evaluate()
    expect((await view()).features.every(f => f.state === 'PROVISIONAL')).toBe(true)
    // Returning the unit makes it a full refund: the backing is lost.
    await db.query(`INSERT INTO ${T(A, 'sale_refund_items')} VALUES ('rz',1)`)
    await evaluate()
    profile = await view()
    expect(profile.features.every(f => f.state === 'GRACE_PERIOD')).toBe(true)
    expect(profile.achievements.find(a => a.code === 'first_steps')?.progress ?? '0').toBe('0')
  })

  it('audits the projection in dry-run without writing, and flags legacy benefits for a business decision', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    // Simulate a benefit granted before the eligibility policy (legacy, vested by the migration).
    await db.query(`UPDATE ${T(A, 'rewards_entitlements')} SET "policyVersion"=0,"vestedAt"="grantedAt"`)
    await db.query(`INSERT INTO ${T(A, 'sale_refunds')} VALUES ('r1','paid-1',:store,'COMPLETED',10000,'2026-12-05T12:00:00.000Z',NULL,'2026-12-05T12:00:00.000Z')`, { replacements: { store: A } })
    await evaluate()
    await db.query(`UPDATE ${T(A, 'rewards_profiles')} SET "currentLevel"='bronze'`) // stale projection
    const s = service()
    const before = await db.query(`SELECT * FROM ${T(A, 'rewards_entitlements')}`, { type: QueryTypes.SELECT })
    const findings = await s.read(async tx => auditRewards(tx, { store: A, program: (await s.latestProgram(tx))!.definition, now, hasUsage: true, wallet: false }))

    expect(findings.map(f => [f.code, f.ref]).sort()).toEqual([
      ['LEGACY_BENEFIT_UNBACKED', 'employees.invite'], ['LEGACY_BENEFIT_UNBACKED', 'whatsapp.access'],
      ['LEVEL_DRIFT', 'level'], ['MEDAL_UNBACKED', 'first_sale']
    ])
    expect(await db.query(`SELECT * FROM ${T(A, 'rewards_entitlements')}`, { type: QueryTypes.SELECT })).toEqual(before)
    // A challenge version published by the merchant (before operator-only authoring) is reported, not reverted.
    await db.query(`INSERT INTO ${T(A, 'rewards_challenge_versions')} ("id","idStore","challengeId","version","name","rule","xp","idempotencyKey","expectedRevision","publishedBy","publishedAt")
      VALUES ('v1',:store,'c1',1,'Reto propio','{}',5000,'k1',1,'owner','2026-12-01T05:00:00.000Z')`, { replacements: { store: A } })
    const withOperator = await s.read(async tx => auditRewards(tx, { store: A, program: (await s.latestProgram(tx))!.definition, now, hasUsage: true, wallet: false, isOperator: id => id === 'ops' }))

    expect(withOperator.filter(f => f.code === 'MERCHANT_AUTHORED_XP').map(f => f.ref)).toEqual(['c1:v1'])
    expect((await view()).features.every(f => f.state === 'UNLOCKED')).toBe(true) // not revoked by the audit
  })

  it('ignores records without merchandise and without value', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await insertSales(db, getTenantName(A), [{ id: 'empty', status: 'concluded', createdAt: '2026-12-05 11:00:00.000 +00:00', netTotal: 0, units: 0 }])
    await evaluate()
    expect((await view()).achievements.find(a => a.code === 'first_sale')?.state).not.toBe('EARNED')
  })

  it('requires the first sale for Iron even with XP from other challenges', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await db.query(`INSERT INTO ${T(A, 'rewards_xp_ledger')} VALUES ('x1',:store,'challenge-1','2026-11-01T05:00:00.000Z',1,1,600,'system','2026-12-01T05:00:00.000Z')`, { replacements: { store: A } })
    await service().write(tx => service().recordTransition(tx, { reason: 'CHALLENGE_XP', causeRef: 'challenge-1', actorId: 'system' }))
    const profile = await view()

    expect(profile).toMatchObject({ xp: '600', level: { code: 'beginner' }, next: { code: 'iron' }, remainingXp: '0', missingRequirements: ['Primera venta'] })
    expect(profile.history).toEqual([])
  })

  it('does not grandfather a new store whose only employee is its owner (store creation inserts it)', async () => {
    await db.query(`INSERT INTO ${T(A, 'employees')} VALUES ('owner',:store,'ACTIVE',1,'2026-12-01','owner-a')`, { replacements: { store: A } })
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    const profile = await view()

    expect(profile.features.map(f => [f.key, f.state])).toEqual([['whatsapp.access', 'LOCKED'], ['employees.invite', 'LOCKED']])
    await db.query(`INSERT INTO ${T(A, 'employees')} VALUES ('e2',:store,'ACTIVE',1,'2026-12-02','user-e2')`, { replacements: { store: A } })
    const repo = createRewardsRepository(A, db)
    const readings = await repo.transaction(tx => new LifetimeMetricsReader(A, { cohort: async () => [], firstSaleAt: async () => null, version: async () => '' }).read(tx, now))

    expect(readings.readings.get('employees.active.count')?.value).toBe('1')
  })

  it('grandfathers existing merchants even when a lazy bootstrap ran before the backfill', async () => {
    await db.query(`INSERT INTO ${T(B, 'employees')} VALUES ('e1',:store,'ACTIVE',1,'2026-06-01','user-e1')`, { replacements: { store: B } })
    await service(B).ready() // lazy bootstrap wins the race: never grandfathers on its own
    expect((await view(B)).features.every(f => f.state === 'LOCKED')).toBe(true)
    await bootstrapMigration(db.getQueryInterface(), getTenantName(B))
    const profile = await view(B)

    expect(profile.features.map(f => [f.state, f.source, f.confirmation])).toEqual([['UNLOCKED', 'GRANDFATHERED', 'GRANDFATHERED'], ['UNLOCKED', 'GRANDFATHERED', 'GRANDFATHERED']])
    expect(profile.level.code).toBe('beginner')
    // Store A has no history and stays locked: tenants are isolated.
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    expect((await view(A)).features.every(f => f.state === 'LOCKED')).toBe(true)
  })

  it('awards once when two connections evaluate the same store concurrently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rewards-program-'))
    const file = new Sequelize({ dialect: 'sqlite', storage: join(dir, 'db.sqlite'), logging: false })
    const other = new Sequelize({ dialect: 'sqlite', storage: join(dir, 'db.sqlite'), logging: false, retry: { max: 50 } })

    try {
      await file.query('PRAGMA journal_mode=WAL')
      await file.query('CREATE TABLE "public.stores" ("idStore" TEXT, "createdAt" TEXT, "id" TEXT)')
      await file.query('CREATE TABLE "public.whatsapp_sessions" ("id" TEXT, "idStore" TEXT, "status" TEXT)')
      await tenant(file, A)
      await bootstrapMigration(file.getQueryInterface(), getTenantName(A))
      await sale(file, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
      for (const c of [file, other]) await c.query('PRAGMA busy_timeout=5000')
      const results = await Promise.all([file, other].map(c => createRewardsAchievementsRunner(A, createRewardsRepository(A, c), false).run(true)))

      expect(results.flatMap(r => r?.earned ?? [])).toEqual(['first_sale'])
      const [{ total }] = await file.query(`SELECT SUM("delta") AS total FROM ${T(A, 'rewards_xp_ledger')}`, { type: QueryTypes.SELECT }) as Array<{ total: number }>

      expect(total).toBe(100)
      const [{ n }] = await file.query(`SELECT COUNT(*) AS n FROM ${T(A, 'rewards_level_history')}`, { type: QueryTypes.SELECT }) as Array<{ n: number }>

      expect(n).toBe(1)
    } finally {
      await other.close()
      await file.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('publishes a new program version with traceable transitions and keeps started targets pinned', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    const v2 = JSON.parse(JSON.stringify(DEFAULT_PROGRAM_V1))

    v2.levels.find((l: { code: string }) => l.code === 'iron').minXp = '200'
    v2.achievements.find((a: { code: string }) => a.code === 'first_steps').rule.value = '20'
    expect(await service().preview(v2)).toMatchObject({ currentLevel: 'iron', projectedLevel: 'beginner' })
    await expect(service().publish(v2, 0, 'p-2', 'operator')).rejects.toThrow('REWARDS_PROGRAM_VERSION_CONFLICT')
    expect(await service().publish(v2, 1, 'p-2', 'operator')).toBe(2)
    expect(await service().publish(v2, 1, 'p-2', 'operator')).toBe(2) // idempotent retry
    await expect(service().publish(DEFAULT_PROGRAM_V1, 2, 'p-2', 'operator')).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')
    const bad = { ...v2, achievements: [...v2.achievements, { ...v2.achievements[0], code: 'fake', rule: { metric: 'season.completed', op: 'gte', value: '1', unit: 'count', window: { kind: 'lifetime' } } }] }

    await expect(service().publish(bad, 2, 'p-3', 'operator')).rejects.toThrow('REWARDS_PROGRAM_INVALID:ACHIEVEMENT_RULE:fake')
    const profile = await view()

    expect(profile).toMatchObject({ programVersion: 2, level: { code: 'beginner' }, highest: { code: 'iron' } })
    expect(profile.history[0]).toMatchObject({ fromLevel: 'iron', toLevel: 'beginner', direction: 'DOWN', reason: 'PROGRAM_VERSION', programVersion: 2 })
    expect(profile.achievements.find(a => a.code === 'first_steps')?.target).toBe('10') // started under v1
    expect(profile.features.every(f => ['UNLOCKED', 'PROVISIONAL'].includes(f.state))).toBe(true) // acquired rights survive the descent
  })

  it('enforces revocation policies and gates operations in the backend', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    const { rewardsFeatureAccessChecker } = await import('../infrastructure/feature-access')

    registerFeatureAccessChecker(rewardsFeatureAccessChecker)
    const context = { access: { idStore: A } } as never

    await expect(enforceFeatureGate('linkWhatsappSession', context)).rejects.toMatchObject({ extensions: { code: 'FEATURE_LOCKED', feature: 'whatsapp.access', title: 'Conecta con tus clientes', actionHref: '/sales' } })
    await expect(enforceFeatureGate('inviteEmployee', context)).rejects.toMatchObject({ extensions: { feature: 'employees.invite' } })
    await expect(enforceFeatureGate('disconnectWhatsappSession', context)).resolves.toBeUndefined()

    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    await expect(enforceFeatureGate('linkWhatsappSession', context)).resolves.toBeUndefined()
    await expect(service().revokeEntitlement('whatsapp.access', 'operator', 'ADMIN_REVIEW')).rejects.toThrow('REWARDS_REVOCATION_NOT_ALLOWED')
    expect(await service().revokeEntitlement('whatsapp.access', 'operator', 'FRAUD_CONFIRMED')).toBe(true)
    await expect(enforceFeatureGate('linkWhatsappSession', context)).rejects.toMatchObject({ extensions: { state: 'REVOKED' } })
    await expect(enforceFeatureGate('inviteEmployee', context)).resolves.toBeUndefined()
    // Another store is not affected by store A's rights.
    await bootstrapMigration(db.getQueryInterface(), getTenantName(B))
    await expect(enforceFeatureGate('inviteEmployee', { access: { idStore: B } } as never)).rejects.toMatchObject({ extensions: { code: 'FEATURE_LOCKED' } })
  })

  it('applies central confirmations and distributes a newer official program once', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    const v2 = JSON.parse(JSON.stringify(DEFAULT_PROGRAM_V1))

    v2.name = 'Programa 2027'
    const status = { program: { version: 7, definitionJson: JSON.stringify(v2) }, confirmed: ['first_sale', 'unknown'] }

    expect(await service().applyCentral(status)).toEqual({ programVersion: 2, confirmed: 1, level: null })
    expect(await service().applyCentral(status)).toEqual({ programVersion: null, confirmed: 0, level: null })
    const profile = await view()

    expect(profile).toMatchObject({ programName: 'Programa 2027', programVersion: 2 })
    expect(profile.achievements.find(a => a.code === 'first_sale')?.confirmation).toBe('CENTRAL')
    expect(profile.features.every(f => f.confirmation === 'CENTRAL')).toBe(true)
  })

  it('unlocks the Instagram photos with the first sale, without touching the connection status or disconnecting', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await instagramMigration(db.getQueryInterface(), getTenantName(A))
    await instagramMigration(db.getQueryInterface(), getTenantName(A)) // retry is a no-op
    const { rewardsFeatureAccessChecker } = await import('../infrastructure/feature-access')

    registerFeatureAccessChecker(rewardsFeatureAccessChecker)
    const context = { access: { idStore: A } } as never

    for (const operation of ['startMediaSourceConnection', 'completeMediaSourceConnection', 'mediaSourceItems']) {
      await expect(enforceFeatureGate(operation, context)).rejects.toMatchObject({ extensions: { code: 'FEATURE_LOCKED', feature: 'media.instagram', requirement: 'first_sale' } })
    }
    for (const operation of ['mediaSourceConnection', 'disconnectMediaSource']) await expect(enforceFeatureGate(operation, context)).resolves.toBeUndefined()
    expect((await view()).programVersion).toBe(2)

    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    await expect(enforceFeatureGate('mediaSourceItems', context)).resolves.toBeUndefined()
    const profile = await view()

    expect(profile.features.map(f => [f.key, f.state])).toEqual([['whatsapp.access', 'PROVISIONAL'], ['employees.invite', 'PROVISIONAL'], ['media.instagram', 'PROVISIONAL']])
    expect(JSON.parse(profile.notifications.find(n => n.kind === 'ACHIEVEMENT_EARNED')?.payload ?? '{}').unlocked).toContain('media.instagram')
  })

  it('gives the Instagram photos to a store that already had its first sale and keeps an operator program', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await bootstrapMigration(db.getQueryInterface(), getTenantName(B))
    await sale(db, A, 'paid-1', 'concluded', '2026-12-05 11:00:00.000 +00:00')
    await evaluate()
    const own = JSON.parse(JSON.stringify(DEFAULT_PROGRAM_V1))

    own.name = 'Programa propio'
    await service().publish(own, 1, 'own', 'operator')
    const before = await view()

    await instagramMigration(db.getQueryInterface(), getTenantName(A))
    await instagramMigration(db.getQueryInterface(), getTenantName(B))
    const after = await view()

    expect(after).toMatchObject({ programName: 'Programa propio', programVersion: 3, xp: before.xp, level: { code: before.level.code } })
    expect(after.notifications).toEqual(before.notifications)
    expect(after.features.find(f => f.key === 'media.instagram')).toMatchObject({ state: 'PROVISIONAL', source: 'ACHIEVEMENT' })
    expect((await view(B)).features.find(f => f.key === 'media.instagram')?.state).toBe('LOCKED')
    // The next evaluation neither repeats the grant nor awards the medal again.
    expect((await evaluate())?.earned).toEqual([])
  })

  it('does not lose the Instagram feature when a central service on the previous release sends its program', async () => {
    await bootstrapMigration(db.getQueryInterface(), getTenantName(A))
    await instagramMigration(db.getQueryInterface(), getTenantName(A))
    const previous = { program: { version: 1, definitionJson: JSON.stringify(DEFAULT_PROGRAM_V1) }, confirmed: [] }

    expect((await service().applyCentral(previous)).programVersion).toBeNull()
    expect((await view()).features.map(f => f.key)).toContain('media.instagram')
    const newer = { program: { version: 2, definitionJson: JSON.stringify({ ...DEFAULT_PROGRAM_V1, name: 'Programa 2027' }) }, confirmed: [] }

    expect((await service().applyCentral(newer)).programVersion).toBe(3)
  })

  it('drops its tables on rollback', async () => {
    await dropProgram(db.getQueryInterface(), getTenantName(A))
    const tables = await db.query(`SELECT name FROM sqlite_master WHERE name LIKE '${getTenantName(A)}.rewards_pro%'`, { type: QueryTypes.SELECT })

    expect(tables).toEqual([])
  })
})
