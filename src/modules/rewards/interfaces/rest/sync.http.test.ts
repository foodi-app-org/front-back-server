/** @jest-environment node */
import type { AddressInfo } from 'node:net'
import express from 'express'
import { QueryTypes, Sequelize, Transaction } from 'sequelize'
import type { CashRepository, Row, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { SequelizeSalesFactsRepository } from '../../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { RewardsSyncInbox } from '../../application/sync-inbox'
import { up as migrateJobs } from '../../infrastructure/db/sequelize/migrations/ddl/20261204150000-rewards-reconcile-jobs'
import { up as migrateSync } from '../../infrastructure/db/sequelize/migrations/ddl/20261205150000-rewards-sync'
import { HttpSyncTransport, syncOnce } from '../../infrastructure/sync/sync-client'
import { RewardsSyncOutbox } from '../../infrastructure/sync/sync-outbox'

jest.mock('@shared/infrastructure/db/sequelize/store-ids', () => ({ listStoreIds: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/migrations/tenant-runner', () => ({ isTenantSchemaOutdated: () => false }))
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { syncBatchHandler } = require('./sync.routes') as typeof import('./sync.routes')

const repo = (connection: Sequelize, idStore: string): CashRepository => {
  const bind = (transaction: unknown): TransactionPort => ({
    table: name => `"tenant.${name}"`,
    query: async <T = Row>(sql: string, params: Row = {}) => await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction, type: QueryTypes.SELECT }) as T[],
    exec: async (sql: string, params: Row = {}) => { await connection.query(sql, { replacements: params as never, transaction: transaction as Transaction }) }
  })
  return { idStore, bind, transaction: async fn => connection.transaction({ type: Transaction.TYPES.IMMEDIATE }, tx => fn(bind(tx))) }
}

it('delivers captured sales over loopback HTTP and acknowledges only after the central commit', async () => {
  const now = new Date('2027-01-01T06:00:00.000Z')
  const local = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const central = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  for (const db of [local, central]) {
    await migrateJobs(db.getQueryInterface(), 'tenant')
    await migrateSync(db.getQueryInterface(), 'tenant')
  }
  for (const statement of [
    'CREATE TABLE "tenant.orders_statuses" ("stPId" TEXT, "pCodeRef" TEXT, "idStatus" TEXT, "idStore" TEXT, "createdAt" TEXT, "updatedAt" TEXT, "netTotal" REAL, "totalProductsPrice" REAL, "discountAmount" REAL, "shoppingCartRefCode" TEXT)',
    'CREATE TABLE "tenant.order_status_types" ("idStatus" TEXT, "state" INTEGER)',
    'CREATE TABLE "tenant.shopping_carts" ("cantProducts" INTEGER, "shoppingCartRefCode" TEXT)',
    'CREATE TABLE "tenant.sale_refunds" ("id" TEXT, "saleId" TEXT, "idStore" TEXT, "status" TEXT, "amountMinor" INTEGER, "confirmedAt" TEXT, "cancelledAt" TEXT, "requestedAt" TEXT)',
    'CREATE TABLE "tenant.sale_refund_items" ("refundId" TEXT, "quantity" INTEGER)',
    `INSERT INTO "tenant.order_status_types" VALUES ('concluded',4)`,
    `INSERT INTO "tenant.orders_statuses" VALUES ('sale-a','A','concluded','store-a','2026-12-02 05:00:00.000 +00:00','2026-12-02 05:00:00.000 +00:00',12345.67,12345.67,0,'cart-a')`,
    `INSERT INTO "tenant.shopping_carts" VALUES (3,'cart-a')`
  ]) await local.query(statement)

  const inbox = new RewardsSyncInbox(repo(central, 'store-a'), () => now)
  const credential = await inbox.register('operator', 'Caja HTTP')
  const app = express()
  app.post('/api/rewards/sync/v1/batches', express.json(), syncBatchHandler({
    available: () => true, storeExists: async id => id === 'store-a', inbox: () => inbox
  }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  try {
    const { port } = server.address() as AddressInfo
    const localRepo = repo(local, 'store-a')
    const outbox = new RewardsSyncOutbox(localRepo, new SequelizeSalesFactsRepository('store-a', localRepo), { installationId: credential.installationId, clock: () => now })
    const transport = new HttpSyncTransport(`http://127.0.0.1:${port}`)
    const link = { storeId: 'store-a', ...credential }

    expect(await syncOnce(outbox, transport, { ...link, token: 'w'.repeat(43) })).toEqual({ captured: 1, acknowledged: 0 })
    const [failed] = await local.query<{ lastError: string }>('SELECT "lastError" FROM "tenant.rewards_sync_outbox"', { type: QueryTypes.SELECT })
    expect(failed.lastError).toBe('HTTP_401')

    await local.query('UPDATE "tenant.rewards_sync_outbox" SET "nextAttemptAt"=:now', { replacements: { now: now.toISOString() } })
    expect(await syncOnce(outbox, transport, link)).toEqual({ captured: 0, acknowledged: 1 })
    const [sale] = await central.query<{ factsJson: string }>('SELECT "factsJson" FROM "tenant.rewards_synced_sales"', { type: QueryTypes.SELECT })
    expect(JSON.parse(sale.factsJson)).toMatchObject({ saleId: 'sale-a', originalMinor: '1234567', soldUnits: 3, refunds: [] })
    expect((await inbox.installations())[0].watermark).toBe('2027-01-01T05:58:00.000Z')
  } finally {
    await new Promise(resolve => server.close(resolve))
    await local.close()
    await central.close()
  }
})
