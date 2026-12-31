/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
 QueryTypes, Sequelize, Transaction
} from 'sequelize'

import type {
 CashRepository, Row, TransactionPort
} from '../../cash_management/domain/repositories/cash.repository'
import type { SaleFacts } from '../../sales/domain/sale-settlement'
import { SequelizeSalesFactsRepository } from '../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { up } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateJobs } from '../infrastructure/db/sequelize/migrations/ddl/20261204150000-rewards-reconcile-jobs'
import { up as migrateWallet } from '../infrastructure/db/sequelize/migrations/ddl/20261204160000-rewards-wallet'
import { up as migrateProgram } from '../infrastructure/db/sequelize/migrations/ddl/20261205170000-rewards-program'
import { up as migrateCampaigns } from '../infrastructure/db/sequelize/migrations/ddl/20261205190000-rewards-campaigns'
import { up as migrateEligibility } from '../infrastructure/db/sequelize/migrations/ddl/20261205210000-rewards-eligibility'
import { RewardsReconcileJobs } from '../infrastructure/reconcile-jobs'
import { RewardChallenges } from './challenges'
import { RewardsCoinWallet } from './coin-wallet'
import { RewardsProgressService } from './progress'

const rule = { metric: 'sales.effective.count', op: 'gte', value: '1', unit: 'count', window: { kind: 'calendar_month', timeZone: 'America/Bogota' } }

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({
  __esModule: true,
  default: () => { throw new Error('This test requires explicitly injected SQLite') }
}))

describe('rewards challenge versions on isolated SQLite', () => {
  let db: Sequelize
  const repo = (idStore: string, connection = db): CashRepository => {
    const bind = (transaction: unknown): TransactionPort => ({
      table: name => `"tenant_store-a.${name}"`,
      query: async <T = Row>(sql: string, params: Row = {}) => await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction, type: QueryTypes.SELECT }) as T[],
      exec: async (sql: string, params: Row = {}) => { await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction }) }
    })

    return { idStore, bind, transaction: async fn => connection.transaction({ type: Transaction.TYPES.IMMEDIATE }, tx => fn(bind(tx))) }
  }

  beforeEach(async () => { db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false }); await up(db.getQueryInterface(), 'tenant_store-a'); await migrateProgress(db.getQueryInterface(), 'tenant_store-a') })
  afterEach(async () => db.close())
  it('preserves published snapshots after a draft changes and rejects stale revisions', async () => {
    const service = new RewardChallenges(repo('store-a'), 'operator-a')
    const draft = await service.create('Reto', rule, 'create-1')

    expect((await service.create('Reto', rule, 'create-1')).id).toBe(draft.id)
    await expect(service.create('Diferente', rule, 'create-1')).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')
    const first = await service.publish(draft.id, 1, 'publish-1')

    expect((await service.publish(draft.id, 1, 'publish-1')).id).toBe(first.id)
    await expect(service.publish(draft.id, 2, 'publish-1')).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')
    const changed = await service.update(draft.id, 2, 'Reto nuevo', { ...rule, value: '3' })

    expect(changed.revision).toBe(3)
    await expect(service.update(draft.id, 2, 'stale', rule)).rejects.toThrow('REWARDS_REVISION_CONFLICT')
    expect(JSON.parse((await service.publishedVersion(draft.id, 1)).rule).value).toBe('1')
    await expect(service.publishedVersion(draft.id, 2)).rejects.toThrow('REWARDS_VERSION_NOT_FOUND')
    const second = await service.publish(draft.id, 3, 'publish-2')

    expect([first.version, second.version]).toEqual([1, 2])
    const rows = await db.query<{ name: string; rule: string }>('SELECT "name", "rule" FROM "tenant_store-a.rewards_challenge_versions" ORDER BY "version"', { type: QueryTypes.SELECT })

    expect(rows.map(row => [row.name, JSON.parse(row.rule).value])).toEqual([['Reto', '1'], ['Reto nuevo', '3']])
  })
  it('does not allow a different tenant to update or publish the challenge', async () => {
    const draft = await new RewardChallenges(repo('store-a'), 'a').create('Reto', rule, 'create-1')
    const other = new RewardChallenges(repo('store-b'), 'b')

    await expect(other.publishedVersion(draft.id, 1)).rejects.toThrow('REWARDS_VERSION_NOT_FOUND')
    await expect(other.publish(draft.id, 1, 'publish-other')).rejects.toThrow('REWARDS_CHALLENGE_NOT_FOUND')
    await expect(other.update(draft.id, 1, 'Otro', rule)).rejects.toThrow('REWARDS_CHALLENGE_NOT_FOUND')
  })
  it('pins a closed month to its published rule and posts XP once, then reverses it for a late confirmed refund', async () => {
    const repository = repo('store-a')
    const challenges = new RewardChallenges(repository, 'operator-a')
    const draft = await challenges.create('Reto mensual', rule, 'xp-create', 500)
    const first = await challenges.publish(draft.id, 1, 'xp-publish')

    await challenges.update(draft.id, 2, 'Otro umbral', { ...rule, value: '3' }, 900)
    const second = await challenges.publish(draft.id, 3, 'xp-publish-2')

    await db.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:first WHERE "id"=:id', {
      replacements: { first: '2026-11-30T12:00:00.000Z', id: first.id }
    })
    await db.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:second WHERE "id"=:id', {
      replacements: { second: '2026-12-05T12:00:00.000Z', id: second.id }
    })

    for (const statement of [
      'CREATE TABLE "tenant_store-a.order_status_types" ("idStatus" TEXT, "state" INTEGER)',
      'CREATE TABLE "tenant_store-a.sale_refunds" ("id" TEXT, "saleId" TEXT, "idStore" TEXT, "status" TEXT, "amountMinor" INTEGER, "confirmedAt" TEXT, "cancelledAt" TEXT, "requestedAt" TEXT)',
      'CREATE TABLE "tenant_store-a.sale_refund_items" ("refundId" TEXT, "quantity" INTEGER)',
      'INSERT INTO "tenant_store-a.order_status_types" VALUES (\'concluded\',4)'
    ]) await db.query(statement)
    // ADR-P10: each tenant schema holds only its own store's sales (light history).
    await saleHistorySchema(db, 'tenant_store-a')
    await insertSales(db, 'tenant_store-a', [{ id: 'sale-a', ref: 'A', status: 'concluded', createdAt: '2026-12-02 05:00:00.000 +00:00', netTotal: 100, units: 1 }])

    let now = new Date('2027-01-01T05:00:00.000Z')
    const facts = new SequelizeSalesFactsRepository('store-a', repository)
    const progress = new RewardsProgressService(repository, facts, () => now)

    expect(await progress.get(draft.id, '2026-12')).toBeNull()
    expect(await progress.reconcile(draft.id, '2026-12', 'operator-a')).toMatchObject({ challengeVersion: 1, matched: true, xp: 500 })
    expect(await progress.reconcile(draft.id, '2026-12', 'operator-a')).toMatchObject({ xp: 500 })
    expect(await progress.xpBalance()).toBe('500')
    expect(await progress.get(draft.id, '2026-12')).toMatchObject({ matched: true, xp: 500 })
    now = new Date('2027-01-10T05:00:00.000Z')
    await db.query('INSERT INTO "tenant_store-a.sale_refunds" VALUES (\'refund-a\',\'sale-a\',\'store-a\',\'PENDING_EXTERNAL\',10000,NULL,NULL,\'2027-01-08T05:00:00.000Z\')')
    await db.query('INSERT INTO "tenant_store-a.sale_refund_items" VALUES (\'refund-a\',1)')
    expect((await progress.reconcile(draft.id, '2026-12', 'operator-a')).xp).toBe(500)
    await db.query('UPDATE "tenant_store-a.sale_refunds" SET "status"=\'COMPLETED\', "confirmedAt"=\'2027-01-09T05:00:00.000Z\' WHERE "id"=\'refund-a\'')
    expect(await progress.reconcile(draft.id, '2026-12', 'operator-a')).toMatchObject({ challengeVersion: 1, matched: false, xp: 0 })
    expect(await progress.xpBalance()).toBe('0')
    const rows = await db.query<{ delta: number }>('SELECT "delta" FROM "tenant_store-a.rewards_xp_ledger" ORDER BY "revision"', { type: QueryTypes.SELECT })

    expect(rows.map(row => row.delta)).toEqual([500, -500])
    expect((await progress.xpHistory(1)).map(row => row.delta)).toEqual([-500])

    const otherRepo = repo('store-b')
    const other = new RewardsProgressService(otherRepo, new SequelizeSalesFactsRepository('store-b', otherRepo), () => now)

    expect(await other.get(draft.id, '2026-12')).toBeNull()
    await expect(other.reconcile(draft.id, '2026-12', 'operator-b')).rejects.toThrow('REWARDS_VERSION_NOT_FOUND')
    expect(await other.xpBalance()).toBe('0')
    expect(await other.xpHistory()).toEqual([])
  })

  it('rolls back progress when the month has no applicable publication or the facts read fails', async () => {
    const repository = repo('store-a')
    const draft = await new RewardChallenges(repository, 'operator-a').create('Borrador', rule, 'draft-only', 100)
    const cohort = jest.fn().mockRejectedValue(new Error('facts unavailable'))
    const progress = new RewardsProgressService(repository, { cohort }, () => new Date('2027-01-10T05:00:00.000Z'))

    await expect(progress.reconcile(draft.id, '2027-01', 'operator-a')).rejects.toThrow('REWARDS_PERIOD_NOT_CLOSED')
    await expect(progress.reconcile(draft.id, '2026-12', 'operator-a')).rejects.toThrow('REWARDS_VERSION_NOT_FOUND')
    expect(cohort).not.toHaveBeenCalled()
    const version = await new RewardChallenges(repository, 'operator-a').publish(draft.id, 1, 'draft-publish')

    await db.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:first WHERE "id"=:id', {
      replacements: { first: '2026-11-30T12:00:00.000Z', id: version.id }
    })
    await expect(progress.reconcile(draft.id, '2026-12', 'operator-a')).rejects.toThrow('facts unavailable')
    expect(await progress.get(draft.id, '2026-12')).toBeNull()
    expect(await progress.xpBalance()).toBe('0')
  })

  it('records one XP delta when two connections reconcile the same month concurrently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pos-rewards-race-'))
    const options = { dialect: 'sqlite', storage: join(dir, 'isolated.sqlite'), logging: false } as const
    const first = new Sequelize(options)
    const second = new Sequelize(options)

    try {
      await up(first.getQueryInterface(), 'tenant_store-a')
      await migrateProgress(first.getQueryInterface(), 'tenant_store-a')
      const challenges = new RewardChallenges(repo('store-a', first), 'operator-a')
      const draft = await challenges.create('Reto', rule, 'race', 100)
      const version = await challenges.publish(draft.id, draft.revision, 'race-publish')

      await first.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:at WHERE "id"=:id', {
        replacements: { at: '2026-11-30T12:00:00.000Z', id: version.id }
      })
      const facts = { cohort: async (): Promise<SaleFacts[]> => [{
        saleId: 'a', saleReference: 'a', orderState: 4, createdAt: '2026-12-02T05:00:00.000Z',
        originalMinor: 10000n, soldUnits: 1, refunds: []
      }] }
      const clock = () => new Date('2027-01-01T05:00:00.000Z')
      const results = await Promise.all([first, second].map(connection =>
        new RewardsProgressService(repo('store-a', connection), facts, clock).reconcile(draft.id, '2026-12', 'operator-a')))

      expect(results.map(result => result.xp)).toEqual([100, 100])
      const ledger = await first.query<{ delta: number }>('SELECT "delta" FROM "tenant_store-a.rewards_xp_ledger"', { type: QueryTypes.SELECT })

      expect(ledger).toEqual([{ delta: 100 }])
    } finally {
      await Promise.all([first.close(), second.close()])
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('discovers closed months after downtime and recovers an expired job without double completion', async () => {
    await migrateJobs(db.getQueryInterface(), 'tenant_store-a')
    const repository = repo('store-a')
    const challenges = new RewardChallenges(repository, 'owner-a')
    const draft = await challenges.create('Mensual', rule, 'automatic-challenge', 100)
    const version = await challenges.publish(draft.id, draft.revision, 'automatic-publish')

    await db.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:date WHERE "id"=:id', {
      replacements: { date: '2026-11-25T12:00:00.000Z', id: version.id }
    })
    const now = new Date('2027-02-05T05:00:00.000Z')
    const queue = new RewardsReconcileJobs(repository)
    const restarted = new RewardsReconcileJobs(repository)

    await queue.schedule('', now)
    await restarted.schedule('', now)
    await restarted.schedule('', now)
    const first = await queue.claim(now)
    const second = await restarted.claim(now)

    expect(first?.monthKey).toBe('2026-12')
    expect(second?.monthKey).toBe('2027-01')
    expect(await restarted.claim(now)).toBeNull()
    expect(await new RewardsReconcileJobs(repo('store-b')).claim(now)).toBeNull()

    const afterLease = new Date('2027-02-05T05:06:00.000Z')
    const recovered = await restarted.claim(afterLease)

    expect(recovered).toMatchObject({ challengeId: draft.id, monthKey: '2026-12' })
    expect(recovered?.leaseId).not.toBe(first?.leaseId)
    if (!first || !second || !recovered) throw new Error('Expected all three claims')
    await queue.finish(first, afterLease, true)
    await restarted.finish(recovered, afterLease, false)
    await restarted.finish(second, afterLease, true)
    expect(await restarted.claim(afterLease)).toBeNull()
    const retry = await restarted.claim(new Date('2027-02-05T05:07:00.000Z'))

    expect(retry).toMatchObject({ monthKey: '2026-12', attempts: 1 })
  })

  it('keeps reviewed credits and redemption compensations idempotent and tenant scoped', async () => {
    await migrateWallet(db.getQueryInterface(), 'tenant_store-a')
    await migrateProgram(db.getQueryInterface(), 'tenant_store-a')
    await migrateEligibility(db.getQueryInterface(), 'tenant_store-a')
    await migrateCampaigns(db.getQueryInterface(), 'tenant_store-a')
    const wallet = new RewardsCoinWallet(repo('store-a'))
    const other = new RewardsCoinWallet(repo('store-b'))
    const grant = await wallet.requestGrant('requester', 'campaign-award-1', 125, 'Entrega revisada')

    expect(await wallet.requestGrant('requester', 'campaign-award-1', 125, 'Entrega revisada')).toEqual(grant)
    await expect(wallet.requestGrant('requester', 'campaign-award-1', 500, 'Otro importe')).rejects.toThrow('REWARDS_IDEMPOTENCY_CONFLICT')
    await expect(wallet.approveGrant('requester', 'campaign-award-1')).rejects.toThrow('REWARDS_SELF_APPROVAL')
    await expect(other.approveGrant('reviewer', 'campaign-award-1')).rejects.toThrow('REWARDS_GRANT_NOT_FOUND')
    expect(await wallet.balance()).toBe(0)
    const approved = await wallet.approveGrant('reviewer', 'campaign-award-1')

    expect(await wallet.approveGrant('reviewer', 'campaign-award-1')).toEqual(approved)
    expect(await wallet.balance()).toBe(125)
    const item = await wallet.createCatalogItem('reviewer', 'catalog-1', 'Premio', 100)

    expect((await wallet.createCatalogItem('reviewer', 'catalog-1', 'Premio', 100)).id).toBe(item.id)
    expect(await other.catalog()).toEqual([])
    await expect(other.redeem('owner-b', item.id, 'same-key')).rejects.toThrow('REWARDS_CATALOG_ITEM_UNAVAILABLE')
    const redemption = await wallet.redeem('owner-a', item.id, 'same-key')

    expect(redemption.status).toBe('PENDING')
    await wallet.deactivateCatalogItem(item.id, 'reviewer')
    expect(await wallet.catalog()).toEqual([])
    expect((await wallet.redeem('owner-a', item.id, 'same-key')).id).toBe(redemption.id)
    expect(await wallet.balance()).toBe(25)
    await expect(other.resolve('reviewer', redemption.id, 'CANCELLED', 'reference')).rejects.toThrow('REWARDS_REDEMPTION_NOT_FOUND')
    await wallet.resolve('reviewer', redemption.id, 'CANCELLED', 'reference')
    await wallet.resolve('reviewer', redemption.id, 'CANCELLED', 'reference')
    await expect(wallet.resolve('reviewer', redemption.id, 'FULFILLED', 'reference')).rejects.toThrow('REWARDS_REDEMPTION_RESOLVED')
    expect(await wallet.balance()).toBe(125)
    expect(await other.balance()).toBe(0)
    const entries = await wallet.history()

    expect(entries.map(entry => entry.delta).sort((a, b) => a - b)).toEqual([-100, 100, 125])
    expect(await other.redemptions()).toEqual([])
  })

  it('serializes concurrent redemptions and rolls back the request that cannot be funded', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pos-wallet-race-'))
    const options = { dialect: 'sqlite', storage: join(dir, 'isolated.sqlite'), logging: false } as const
    const first = new Sequelize(options)
    const second = new Sequelize(options)

    try {
      await migrateWallet(first.getQueryInterface(), 'tenant_store-a')
      await migrateProgram(first.getQueryInterface(), 'tenant_store-a')
      await migrateEligibility(first.getQueryInterface(), 'tenant_store-a')
      await migrateCampaigns(first.getQueryInterface(), 'tenant_store-a')
      const [left, right] = [first, second].map(connection => new RewardsCoinWallet(repo('store-a', connection)))
      const item = await left.createCatalogItem('reviewer', 'catalog-1', 'Premio', 100)

      await left.requestGrant('requester', 'campaign-award-1', 100, 'Entrega revisada')
      await Promise.all([left, right].map(wallet => wallet.approveGrant('reviewer', 'campaign-award-1')))
      expect(await left.balance()).toBe(100)
      const outcomes = await Promise.allSettled([
        left.redeem('owner', item.id, 'attempt-1'),
        right.redeem('owner', item.id, 'attempt-2')
      ])

      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
      const rejection = outcomes.find(outcome => outcome.status === 'rejected')

      expect(rejection?.reason).toMatchObject({ message: 'REWARDS_INSUFFICIENT_COINS' })
      expect(await left.balance()).toBe(0)
      expect(await right.redemptions()).toHaveLength(1)
      const [redeemed] = await left.redemptions()

      expect((await right.resolve('reviewer', redeemed.id, 'FULFILLED', 'delivery-1')).status).toBe('FULFILLED')
      expect(await left.balance()).toBe(0)
      expect(await right.history()).toHaveLength(2)
    } finally {
      await Promise.all([first.close(), second.close()])
      await rm(dir, { recursive: true, force: true })
    }
  })

})
