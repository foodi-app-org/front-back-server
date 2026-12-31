/** @jest-environment node */
import {
 QueryTypes, Sequelize, Transaction
} from 'sequelize'

import type {
 CashRepository, Row, TransactionPort
} from '../../cash_management/domain/repositories/cash.repository'
import { SequelizeSalesFactsRepository } from '../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { saleIdempotencyKey, type SaleSyncEvent } from '../domain/sync-events'
import { up as migrateChallenges } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateJobs } from '../infrastructure/db/sequelize/migrations/ddl/20261204150000-rewards-reconcile-jobs'
import { down as dropSync,up as migrateSync } from '../infrastructure/db/sequelize/migrations/ddl/20261205150000-rewards-sync'
import {
type SyncLink, syncOnce, type SyncTransport
} from '../infrastructure/sync/sync-client'
import { RewardsSyncOutbox } from '../infrastructure/sync/sync-outbox'
import { RewardsFactsSource } from '../infrastructure/sync/synced-sales-facts'
import { RewardChallenges } from './challenges'
import { RewardsProgressService } from './progress'
import { RewardsSyncInbox, SyncAuthenticationError } from './sync-inbox'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({
  __esModule: true,
  default: () => { throw new Error('This test requires explicitly injected SQLite') }
}))

const rule = { metric: 'sales.effective.count', op: 'gte', value: '2', unit: 'count', window: { kind: 'calendar_month', timeZone: 'America/Bogota' } }
const repo = (connection: Sequelize, idStore: string): CashRepository => {
  const bind = (transaction: unknown): TransactionPort => ({
    table: name => `"tenant_store-a.${name}"`,
    query: async <T = Row>(sql: string, params: Row = {}) => await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction, type: QueryTypes.SELECT }) as T[],
    exec: async (sql: string, params: Row = {}) => { await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction }) }
  })

  return { idStore, bind, transaction: async fn => connection.transaction({ type: Transaction.TYPES.IMMEDIATE }, tx => fn(bind(tx))) }
}
const migrate = async (db: Sequelize) => {
  const qi = db.getQueryInterface()

  await migrateChallenges(qi, 'tenant_store-a')
  await migrateProgress(qi, 'tenant_store-a')
  await migrateJobs(qi, 'tenant_store-a')
  await migrateSync(qi, 'tenant_store-a')
}
const salesTables = [
  'CREATE TABLE "tenant_store-a.order_status_types" ("idStatus" TEXT, "state" INTEGER)',
  'CREATE TABLE "tenant_store-a.sale_refunds" ("id" TEXT, "saleId" TEXT, "idStore" TEXT, "status" TEXT, "amountMinor" INTEGER, "confirmedAt" TEXT, "cancelledAt" TEXT, "requestedAt" TEXT)',
  'CREATE TABLE "tenant_store-a.sale_refund_items" ("refundId" TEXT, "quantity" INTEGER)',
  'INSERT INTO "tenant_store-a.order_status_types" VALUES (\'concluded\',4),(\'rejected\',5),(\'open\',1)'
]

describe('Rewards local-to-central synchronization on isolated SQLite', () => {
  let local: Sequelize
  let central: Sequelize
  let now: Date
  const clock = () => now

  beforeEach(async () => {
    local = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    central = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    await migrate(local)
    await migrate(central)
    for (const statement of salesTables) await local.query(statement)
    // ADR-P10: sales live in the light history; each tenant schema holds only its own store's sales.
    await saleHistorySchema(local, 'tenant_store-a')
    await insertSales(local, 'tenant_store-a', [
      { id: 'sale-a', ref: 'A', status: 'concluded', createdAt: '2026-12-02 05:00:00.000 +00:00', netTotal: 100, units: 1 },
      { id: 'sale-b', ref: 'B', status: 'concluded', createdAt: '2026-12-03 05:00:00.000 +00:00', netTotal: 200, units: 2 },
      { id: 'sale-open', ref: 'C', status: 'open', createdAt: '2026-12-03 05:00:00.000 +00:00', netTotal: 50, units: 1 }
    ])
    now = new Date('2027-01-01T06:00:00.000Z')
  })
  afterEach(async () => { await local.close(); await central.close() })

  const setup = async () => {
    const localRepo = repo(local, 'store-a')
    const inbox = new RewardsSyncInbox(repo(central, 'store-a'), clock)
    const credential = await inbox.register('operator', 'Caja principal')
    const link: SyncLink = { storeId: 'store-a', ...credential }
    const outbox = new RewardsSyncOutbox(localRepo, new SequelizeSalesFactsRepository('store-a', localRepo), {
      installationId: credential.installationId, clock
    })
    let loseResponse = false
    let offline = false
    const transport: SyncTransport = {
      send: async (target, request) => {
        if (offline) throw Object.assign(new Error('NETWORK'), { name: 'SyncTransportError' })
        const acks = await inbox.accept({ installationId: target.installationId, token: target.token, events: request.events, watermark: request.watermark })

        if (loseResponse) throw new Error('response lost after central commit')

        return acks.filter((a): a is { eventId: string; status: typeof a.status; reason: string | null } => a.eventId !== null)
      }
    }
    const control = { lose: (value: boolean) => { loseResponse = value }, offline: (value: boolean) => { offline = value } }

    return { localRepo, inbox, link, outbox, transport, control }
  }
  const projection = () => central.query<{ saleId: string; aggregateVersion: number; factsJson: string }>(
    'SELECT "saleId","aggregateVersion","factsJson" FROM "tenant_store-a.rewards_synced_sales" ORDER BY "saleId"', { type: QueryTypes.SELECT })

  it('captures concluded sales once, survives a lost acknowledgement and offline periods without duplicate effects', async () => {
    const { outbox, transport, link, inbox, control } = await setup()

    control.offline(true)
    expect(await syncOnce(outbox, transport, link)).toEqual({ captured: 2, acknowledged: 0 })
    expect((await outbox.stats()).pending).toBe(2)
    expect(await outbox.capture()).toBe(0) // unchanged facts are not appended again

    control.offline(false)
    control.lose(true)
    now = new Date('2027-01-01T06:05:00.000Z')
    expect((await syncOnce(outbox, transport, link)).acknowledged).toBe(0)
    expect(await projection()).toHaveLength(2) // committed centrally, acknowledgement lost

    control.lose(false)
    now = new Date('2027-01-01T08:00:00.000Z')
    expect((await syncOnce(outbox, transport, link)).acknowledged).toBe(2)
    const inboxRows = await central.query<{ status: string }>('SELECT "status" FROM "tenant_store-a.rewards_sync_inbox"', { type: QueryTypes.SELECT })

    expect(inboxRows.map(r => r.status)).toEqual(['ACCEPTED', 'ACCEPTED'])
    expect((await projection()).map(r => [r.saleId, r.aggregateVersion])).toEqual([['sale-a', 1], ['sale-b', 2]])
    expect(await outbox.stats()).toMatchObject({ pending: 0, quarantined: 0 })
    const [installation] = await inbox.installations()

    expect(installation).toMatchObject({ status: 'ACTIVE', coverageFrom: '2026-12-01T05:00:00.000Z', watermark: '2027-01-01T07:58:00.000Z' })
  })

  it('sends confirmed refunds as newer versions, ignores reordered and replayed events and quarantines incompatible ones', async () => {
    const { outbox, transport, link, inbox } = await setup()

    await syncOnce(outbox, transport, link)
    const [first] = await local.query<{ envelope: string }>('SELECT "envelope" FROM "tenant_store-a.rewards_sync_outbox" WHERE "seq"=1', { type: QueryTypes.SELECT })
    const original = JSON.parse(first.envelope) as SaleSyncEvent

    now = new Date('2027-01-05T05:00:00.000Z')
    await local.query('INSERT INTO "tenant_store-a.sale_refunds" VALUES (\'refund-a\',\'sale-a\',\'store-a\',\'PENDING_EXTERNAL\',10000,NULL,NULL,\'2027-01-04T05:00:00.000Z\')')
    await local.query('INSERT INTO "tenant_store-a.sale_refund_items" VALUES (\'refund-a\',1)')
    await syncOnce(outbox, transport, link)
    await local.query('UPDATE "tenant_store-a.sale_refunds" SET "status"=\'COMPLETED\',"confirmedAt"=\'2027-01-05T04:00:00.000Z\' WHERE "id"=\'refund-a\'')
    now = new Date('2027-01-05T05:10:00.000Z')
    await syncOnce(outbox, transport, link)
    const rows = await local.query<{ seq: number; envelope: string; ackStatus: string }>('SELECT "seq","envelope","ackStatus" FROM "tenant_store-a.rewards_sync_outbox" ORDER BY "seq"', { type: QueryTypes.SELECT })

    expect(rows.map(r => [r.seq, (JSON.parse(r.envelope) as SaleSyncEvent).type, r.ackStatus])).toEqual([
      [1, 'sale.completed', 'ACCEPTED'], [2, 'sale.completed', 'ACCEPTED'],
      [3, 'sale.completed', 'ACCEPTED'], [4, 'sale.refund.completed', 'ACCEPTED']
    ])
    const saleA = (await projection()).find(r => r.saleId === 'sale-a')

    expect(saleA?.aggregateVersion).toBe(4)
    expect(JSON.parse(saleA?.factsJson ?? '{}').refunds[0]).toMatchObject({ status: 'COMPLETED', amountMinor: '10000' })

    const credentials = { installationId: link.installationId, token: link.token }

    // Same event id with a different body: the stored result is returned and nothing changes.
    expect(await inbox.accept({ ...credentials, events: [{ ...original, payload: { ...original.payload, originalMinor: '1' } }] }))
      .toEqual([{ eventId: original.eventId, status: 'ACCEPTED', reason: null }])
    // A different event id for an already received business key.
    expect((await inbox.accept({ ...credentials, events: [{ ...original, eventId: 'replayed-1' }] }))[0]).toMatchObject({ status: 'DUPLICATE' })
    // An older snapshot that arrives late does not replace the newer facts.
    const late = { ...original, eventId: 'late-1', aggregateVersion: 3, idempotencyKey: saleIdempotencyKey(link.installationId, 'sale-a', 3) }

    expect((await inbox.accept({ ...credentials, events: [late] }))[0]).toMatchObject({ status: 'DUPLICATE' })
    const older = { ...original, eventId: 'late-2', aggregateVersion: 2, idempotencyKey: saleIdempotencyKey(link.installationId, 'sale-a', 2) }

    expect((await inbox.accept({ ...credentials, events: [older] }))[0]).toMatchObject({ status: 'STALE' })
    expect((await projection()).find(r => r.saleId === 'sale-a')?.aggregateVersion).toBe(4)
    // Incompatible schema and inconsistent facts are kept in durable quarantine.
    const future = { ...original, eventId: 'future-1', schemaVersion: 2 }
    const lying = { ...original, eventId: 'lying-1', aggregateVersion: 9, idempotencyKey: saleIdempotencyKey(link.installationId, 'sale-a', 9), type: 'sale.cancelled' }

    expect((await inbox.accept({ ...credentials, events: [future, lying] })).map(a => a.reason)).toEqual(['SCHEMA_VERSION_UNSUPPORTED', 'TYPE_MISMATCH'])
    const quarantined = await central.query<{ eventId: string }>('SELECT "eventId" FROM "tenant_store-a.rewards_sync_inbox" WHERE "status"=\'QUARANTINED\' ORDER BY "eventId"', { type: QueryTypes.SELECT })

    expect(quarantined.map(r => r.eventId)).toEqual(['future-1', 'lying-1'])
  })

  it('authenticates the installation per store, rejects revoked credentials and ownership conflicts', async () => {
    const { outbox, transport, link, inbox } = await setup()

    await syncOnce(outbox, transport, link)
    const [first] = await local.query<{ envelope: string }>('SELECT "envelope" FROM "tenant_store-a.rewards_sync_outbox" WHERE "seq"=1', { type: QueryTypes.SELECT })
    const event = JSON.parse(first.envelope) as SaleSyncEvent

    await expect(inbox.accept({ installationId: link.installationId, token: 'x'.repeat(43), events: [] })).rejects.toBeInstanceOf(SyncAuthenticationError)
    const otherStore = new RewardsSyncInbox(repo(central, 'store-b'), clock)

    await expect(otherStore.accept({ installationId: link.installationId, token: link.token, events: [] })).rejects.toBeInstanceOf(SyncAuthenticationError)

    const second = await inbox.register('operator', 'Caja 2')
    const stolen = { ...event, eventId: 'second-1', installationId: second.installationId, aggregateVersion: 50, idempotencyKey: saleIdempotencyKey(second.installationId, 'sale-a', 50) }

    expect((await inbox.accept({ ...second, events: [stolen] }))[0]).toMatchObject({ status: 'QUARANTINED', reason: 'SALE_OWNER_CONFLICT' })
    // An event signed by one installation cannot claim another one.
    expect((await inbox.accept({ ...second, events: [{ ...event, eventId: 'claim-1' }] }))[0]).toMatchObject({ reason: 'IDENTITY_MISMATCH' })

    await inbox.revoke('operator', second.installationId)
    await expect(inbox.accept({ ...second, events: [] })).rejects.toBeInstanceOf(SyncAuthenticationError)
  })

  it('evaluates central XP only from complete synchronized evidence and reverses it after a synced refund', async () => {
    const { outbox, transport, link } = await setup()
    const centralRepo = repo(central, 'store-a')
    const challenges = new RewardChallenges(centralRepo, 'operator')
    const draft = await challenges.create('Dos ventas', rule, 'sync-create', 500)
    const version = await challenges.publish(draft.id, 1, 'sync-publish')

    await central.query('UPDATE "tenant_store-a.rewards_challenge_versions" SET "publishedAt"=:at WHERE "id"=:id', { replacements: { at: '2026-11-20T00:00:00.000Z', id: version.id } })
    const progress = new RewardsProgressService(centralRepo, new RewardsFactsSource('store-a', centralRepo, true), clock)

    await expect(progress.reconcile(draft.id, '2026-12', 'system')).rejects.toThrow('REWARDS_SYNC_INCOMPLETE')
    now = new Date('2027-01-01T05:00:30.000Z')
    await syncOnce(outbox, transport, link)
    // The watermark (now minus the settle margin) has not reached the month end yet.
    await expect(progress.reconcile(draft.id, '2026-12', 'system')).rejects.toThrow('REWARDS_SYNC_INCOMPLETE')
    now = new Date('2027-01-01T06:00:00.000Z')
    await syncOnce(outbox, transport, link)
    expect(await progress.reconcile(draft.id, '2026-12', 'system')).toMatchObject({ matched: true, xp: 500 })

    await local.query('INSERT INTO "tenant_store-a.sale_refunds" VALUES (\'refund-b\',\'sale-b\',\'store-a\',\'COMPLETED\',20000,\'2027-01-03T05:00:00.000Z\',NULL,\'2027-01-03T04:00:00.000Z\')')
    await local.query('INSERT INTO "tenant_store-a.sale_refund_items" VALUES (\'refund-b\',2)')
    now = new Date('2027-01-03T06:00:00.000Z')
    await syncOnce(outbox, transport, link)
    expect(await progress.reconcile(draft.id, '2026-12', 'system')).toMatchObject({ matched: false, xp: 0 })
    expect(await progress.reconcile(draft.id, '2026-12', 'system')).toMatchObject({ xp: 0 })
    const ledger = await central.query<{ delta: number }>('SELECT "delta" FROM "tenant_store-a.rewards_xp_ledger" ORDER BY "revision"', { type: QueryTypes.SELECT })

    expect(ledger.map(r => r.delta)).toEqual([500, -500])

    // A local installation (no central authority) keeps evaluating its own sales tables.
    const localRepo = repo(local, 'store-a')
    const localFacts = new RewardsFactsSource('store-a', localRepo, false)
    const cohort = await localRepo.transaction(tx => localFacts.cohort({ startAt: '2026-12-01T05:00:00.000Z', endAt: '2027-01-01T05:00:00.000Z' }, tx))

    expect(cohort.map(f => f.saleId).sort()).toEqual(['sale-a', 'sale-b'])
  })

  it('backfills older months before reporting a watermark', async () => {
    await insertSales(local, 'tenant_store-a', [{ id: 'sale-old', ref: 'O', status: 'concluded', createdAt: '2026-10-15 05:00:00.000 +00:00', netTotal: 90, units: 0 }])
    const { localRepo, link } = await setup()
    const outbox = new RewardsSyncOutbox(localRepo, new SequelizeSalesFactsRepository('store-a', localRepo), {
      installationId: link.installationId, clock, coverageFrom: '2026-10-01T05:00:00.000Z'
    })

    expect(await outbox.capture()).toBe(3) // rolling window plus October
    expect((await outbox.stats()).capturedThrough).toBeNull()
    expect(await outbox.capture()).toBe(0) // November backfill reaches the rolling window
    expect((await outbox.stats()).capturedThrough).toBe('2027-01-01T05:58:00.000Z')
    expect((await outbox.pending()).watermark).toEqual({ coverageFrom: '2026-10-01T05:00:00.000Z', capturedThrough: '2027-01-01T05:58:00.000Z' })
  })

  it('drops the synchronization tables on rollback', async () => {
    await dropSync(central.getQueryInterface(), 'tenant_store-a')
    const tables = await central.query<{ name: string }>('SELECT name FROM sqlite_master WHERE type=\'table\' AND name LIKE \'tenant_store-a.rewards_sync%\'', { type: QueryTypes.SELECT })

    expect(tables).toEqual([])
  })
})
