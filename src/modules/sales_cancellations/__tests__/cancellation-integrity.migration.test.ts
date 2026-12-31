/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import {
  CANCELLATION_FISCAL_STATUSES, CANCELLATION_KINDS, CANCELLATION_PHASES, CANCELLATION_TRANSITIONS
} from '../domain/cancellation-operation'
import {
  MIGRATION_FINAL_PHASES, MIGRATION_FISCAL_STATUSES, MIGRATION_KINDS, MIGRATION_PHASES
} from '../infrastructure/db/sequelize/migrations/ddl/20261204120000-cancellation-operations-integrity'

const STORE = 'store-cancel-integrity-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Migración de integridad de cancelaciones', () => {
  it('los dominios congelados coinciden con el dominio actual (una fase nueva exige migración)', () => {
    const sorted = (x: readonly string[]) => [...x].sort()

    expect(sorted(MIGRATION_PHASES)).toEqual(sorted(CANCELLATION_PHASES))
    expect(sorted(MIGRATION_KINDS)).toEqual(sorted(CANCELLATION_KINDS))
    expect(sorted(MIGRATION_FISCAL_STATUSES)).toEqual(sorted(CANCELLATION_FISCAL_STATUSES))
    const finals = CANCELLATION_PHASES.filter(p => CANCELLATION_TRANSITIONS[p].length === 0 && p !== 'NEEDS_REVIEW')

    expect(sorted(MIGRATION_FINAL_PHASES)).toEqual(sorted(finals))
  })

  describe('SQLite real', () => {
    beforeAll(() => sandbox.setup())
    afterAll(() => sandbox.teardown())
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const repo = () => new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE) as any
    const insert = (id: string, phase: string) => repo().transaction((tx: { exec: (s: string, p: object) => Promise<void>; table: (n: string) => string }) =>
      tx.exec(`INSERT INTO ${tx.table('sale_cancellation_operations')}
        ("id","idStore","saleId","saleReference","kind","phase","idempotencyKey","requestHash","refundKey","refundId","reason",
         "requestedBy","requestedAt","updatedAt","fiscalStatus","providerVerified")
        VALUES (:id,:store,:id,:id,'PAID_REFUND',:phase,:id,'h',NULL,NULL,'x','x',:at,:at,'NOT_EVALUATED',false)`,
      { id, store: STORE, phase, at: new Date().toISOString() }))
    const fiscal = async (id: string) => (await repo().read((tx: { query: (s: string, p: object) => Promise<Array<{ fiscalStatus: string }>>; table: (n: string) => string }) =>
      tx.query(`SELECT "fiscalStatus" FROM ${tx.table('sale_cancellation_operations')} WHERE "id"=:id`, { id })))[0].fiscalStatus
    const events = async (id: string) => (await repo().read((tx: { query: (s: string) => Promise<Array<{ payload: string }>>; table: (n: string) => string }) =>
      tx.query(`SELECT "payload" FROM ${tx.table('outbox_events')} WHERE "type"='SALE_CANCELLATION_CREDIT_NOTE_REQUIRED'`)))
      .filter(row => JSON.parse(row.payload).operationId === id)

    it('rellena la obligación fiscal de cierres previos una sola vez (idempotente) y crea el índice', async () => {
      await insert('legacy-cash', 'RECORDED_CASH')
      await insert('legacy-withdrawn', 'WITHDRAWN')
      await insert('legacy-open', 'PENDING_EXTERNAL')
      const { up, cancellationGuardsMissing, activeCancellationUniqueSpec } = require('../infrastructure/db/sequelize/migrations/ddl/20261204120000-cancellation-operations-integrity')
      const { ensureUniqueIndex } = require('../../../shared/infrastructure/db/sequelize/migrations/unique-index')

      await up(sandbox.db.connect().getQueryInterface(), sandbox.db.tenant)
      await up(sandbox.db.connect().getQueryInterface(), sandbox.db.tenant)
      expect(await fiscal('legacy-cash')).toBe('CREDIT_NOTE_PENDING')
      expect(await fiscal('legacy-withdrawn')).toBe('NOT_REQUIRED')
      expect(await fiscal('legacy-open')).toBe('NOT_EVALUATED')
      expect(await events('legacy-cash')).toHaveLength(1)
      expect(JSON.parse((await events('legacy-cash'))[0].payload)).toMatchObject({ backfill: true })
      expect(await cancellationGuardsMissing(sandbox.db.connect(), sandbox.db.tenant)).toEqual([])
      const outcome = await ensureUniqueIndex(sandbox.db.connect(), activeCancellationUniqueSpec(sandbox.db.connect(), sandbox.db.tenant), 'check')

      expect(outcome.status).toBe('PRESENT')
    })
  })
})
