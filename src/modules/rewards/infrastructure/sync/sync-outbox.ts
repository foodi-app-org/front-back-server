import { randomUUID } from 'node:crypto'
import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED, type SaleFacts } from '../../../sales/domain/sale-settlement'
import { toStoredUtcFormat } from '@shared/utils/period-range.utils'
import { bogotaMonthKey, rewardsMonth } from '../../domain/monthly-period'
import {
  payloadHash, saleEventType, saleIdempotencyKey, salePayload,
  SYNC_MAX_BATCH, SYNC_SCHEMA_VERSION, type SaleSyncEvent, type SyncAckStatus
} from '../../domain/sync-events'

export interface SyncFactsReader {
  cohort(range: { startAt: string; endAt: string }, tx: TransactionPort): Promise<SaleFacts[]>
  bySaleIds(ids: readonly string[], tx: TransactionPort): Promise<SaleFacts[]>
}

export type SyncWatermark = { coverageFrom: string; capturedThrough: string }
export type PendingBatch = { events: SaleSyncEvent[]; watermark: SyncWatermark | null }
export type SyncAck = { eventId: string; status: SyncAckStatus }

type Cursor = { coverageFrom: string; backfillThrough: string; capturedThrough: string | null }
type Options = {
  installationId: string
  /** First instant whose sales are synchronized. Defaults to the start of the previous Bogotá month. */
  coverageFrom?: string
  clock?: () => Date
  /** Rescanned interval before the last capture, for writes committed with an older timestamp. */
  overlapMs?: number
  /** Margin kept open behind "now" for transactions still in flight. */
  settleMs?: number
}

const MINUTE = 60_000
const RELEVANT = new Set([ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED])
const minIso = (a: string, b: string): string => (a < b ? a : b)
const previousMonthStart = (now: Date): string => {
  const current = rewardsMonth(bogotaMonthKey(now)).periodStart
  return rewardsMonth(bogotaMonthKey(new Date(Date.parse(current) - 1))).periodStart
}

/**
 * Installation side of Rewards synchronization. It never runs inside checkout: a background pass
 * compares the current sale facts with the last captured hash and appends one outbox row per change.
 * The write transaction takes the SQLite lock first, re-reads the candidate sales and assigns the
 * per-store sequence, so a sequence number always describes a state at least as new as the previous one.
 */
export class RewardsSyncOutbox {
  private readonly clock: () => Date
  private readonly overlapMs: number
  private readonly settleMs: number

  constructor(
    private readonly repository: CashRepository,
    private readonly facts: SyncFactsReader,
    private readonly options: Options
  ) {
    this.clock = options.clock ?? (() => new Date())
    this.overlapMs = options.overlapMs ?? 10 * MINUTE
    this.settleMs = options.settleMs ?? 2 * MINUTE
  }

  private get store(): string { return this.repository.idStore }

  private read<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  private async cursor(tx: TransactionPort): Promise<Cursor | null> {
    const [row] = await tx.query<Cursor>(`SELECT "coverageFrom","backfillThrough","capturedThrough"
      FROM ${tx.table('rewards_sync_cursor')} WHERE "idStore"=:store`, { store: this.store })
    return row ?? null
  }

  private async changedSaleIds(tx: TransactionPort, since: string): Promise<string[]> {
    const orders = await tx.query<{ id: string }>(`SELECT o."stPId" AS "id" FROM ${tx.table('orders_statuses')} o
      WHERE o."idStore"=:store AND o."updatedAt" >= :since`, { store: this.store, since: toStoredUtcFormat(since) })
    const refunds = await tx.query<{ id: string }>(`SELECT DISTINCT r."saleId" AS "id" FROM ${tx.table('sale_refunds')} r
      WHERE r."idStore"=:store AND (r."requestedAt" >= :since OR r."confirmedAt" >= :since OR r."cancelledAt" >= :since)`,
    { store: this.store, since })
    return [...new Set([...orders, ...refunds].map(r => String(r.id)))]
  }

  private async capturedHashes(tx: TransactionPort, ids: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await tx.query<{ saleId: string; factsHash: string }>(`SELECT "saleId","factsHash"
        FROM ${tx.table('rewards_sync_sale_state')} WHERE "idStore"=:store AND "saleId" IN (:ids)`,
      { store: this.store, ids: ids.slice(i, i + 500) })
      for (const row of rows) map.set(row.saleId, row.factsHash)
    }
    return map
  }

  private relevant(facts: SaleFacts[], coverageFrom: string): SaleFacts[] {
    return facts.filter(f => RELEVANT.has(f.orderState) && f.createdAt >= coverageFrom)
  }

  /**
   * One capture pass. Returns the number of appended events. Backfill advances one month per pass.
   * `capturedThrough` advances only after the backfill reached the rolling window.
   */
  async capture(): Promise<number> {
    const startedAt = this.clock()
    const now = startedAt.toISOString()
    const defaultCoverage = this.options.coverageFrom ?? previousMonthStart(startedAt)

    // Phase 1 (read only): find sales whose facts differ from the captured hash.
    const plan = await this.read(async tx => {
      const cursor = await this.cursor(tx) ?? { coverageFrom: defaultCoverage, backfillThrough: defaultCoverage, capturedThrough: null }
      const rollingStart = minIso(now, cursor.coverageFrom > previousMonthStart(startedAt) ? cursor.coverageFrom : previousMonthStart(startedAt))
      const ranges: Array<{ startAt: string; endAt: string }> = [{ startAt: rollingStart, endAt: now }]
      let backfillThrough = cursor.backfillThrough
      if (backfillThrough < rollingStart) {
        const next = rewardsMonth(bogotaMonthKey(new Date(backfillThrough))).endAt
        backfillThrough = minIso(next, rollingStart)
        ranges.push({ startAt: cursor.backfillThrough, endAt: backfillThrough })
      }
      const sales = new Map<string, SaleFacts>()
      for (const range of ranges) for (const f of await this.facts.cohort(range, tx)) sales.set(f.saleId, f)
      const since = new Date(Date.parse(cursor.capturedThrough ?? cursor.coverageFrom) - this.overlapMs).toISOString()
      const changed = (await this.changedSaleIds(tx, since)).filter(id => !sales.has(id))
      for (let i = 0; i < changed.length; i += 500) {
        for (const f of await this.facts.bySaleIds(changed.slice(i, i + 500), tx)) sales.set(f.saleId, f)
      }
      const relevant = this.relevant([...sales.values()], cursor.coverageFrom)
      const hashes = await this.capturedHashes(tx, relevant.map(f => f.saleId))
      const candidates = relevant.filter(f => hashes.get(f.saleId) !== payloadHash(salePayload(f))).map(f => f.saleId)
      const caughtUp = backfillThrough >= rollingStart
      return { cursor, backfillThrough, candidates, caughtUp }
    })

    // Phase 2 (write): lock, re-read candidates, append to the outbox and advance the cursor atomically.
    const capturedThrough = new Date(startedAt.getTime() - this.settleMs).toISOString()
    return this.repository.transaction(async tx => {
      await tx.exec(`INSERT INTO ${tx.table('rewards_sync_cursor')} ("idStore","coverageFrom","backfillThrough","capturedThrough","updatedAt")
        VALUES (:store,:coverageFrom,:coverageFrom,NULL,:now)
        ON CONFLICT ("idStore") DO UPDATE SET "updatedAt"=EXCLUDED."updatedAt"`,
      { store: this.store, coverageFrom: plan.cursor.coverageFrom, now })
      const current = await this.cursor(tx)
      if (!current || current.backfillThrough !== plan.cursor.backfillThrough || current.capturedThrough !== plan.cursor.capturedThrough) {
        return 0 // Another pass advanced the cursor in between; the next pass starts from its state.
      }
      const fresh = this.relevant(await this.facts.bySaleIds(plan.candidates, tx), current.coverageFrom)
      const hashes = await this.capturedHashes(tx, fresh.map(f => f.saleId))
      const [{ last }] = await tx.query<{ last: number | null }>(`SELECT MAX("seq") AS "last"
        FROM ${tx.table('rewards_sync_sale_state')} WHERE "idStore"=:store`, { store: this.store })
      let seq = Number(last ?? 0)
      let appended = 0
      for (const facts of fresh.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.saleId.localeCompare(b.saleId))) {
        const payload = salePayload(facts)
        const hash = payloadHash(payload)
        if (hashes.get(facts.saleId) === hash) continue
        seq += 1
        const timestamps = [facts.createdAt, ...facts.refunds.flatMap(r => [r.requestedAt, r.confirmedAt, r.cancelledAt ?? null])]
        const event: SaleSyncEvent = {
          eventId: randomUUID(), type: saleEventType(facts), schemaVersion: SYNC_SCHEMA_VERSION,
          merchantId: this.store, installationId: this.options.installationId,
          aggregateType: 'sale', aggregateId: facts.saleId, aggregateVersion: seq,
          occurredAt: timestamps.filter((t): t is string => Boolean(t)).sort().at(-1) ?? facts.createdAt,
          recordedAt: now, idempotencyKey: saleIdempotencyKey(this.options.installationId, facts.saleId, seq), payload
        }
        await tx.exec(`INSERT INTO ${tx.table('rewards_sync_outbox')}
          ("idStore","seq","eventId","saleId","envelope","createdAt","attempts","nextAttemptAt")
          VALUES (:store,:seq,:eventId,:saleId,:envelope,:now,0,:now)`,
        { store: this.store, seq, eventId: event.eventId, saleId: facts.saleId, envelope: JSON.stringify(event), now })
        await tx.exec(`INSERT INTO ${tx.table('rewards_sync_sale_state')} ("idStore","saleId","factsHash","seq","capturedAt")
          VALUES (:store,:saleId,:hash,:seq,:now)
          ON CONFLICT ("idStore","saleId") DO UPDATE SET "factsHash"=EXCLUDED."factsHash","seq"=EXCLUDED."seq","capturedAt"=EXCLUDED."capturedAt"`,
        { store: this.store, saleId: facts.saleId, hash, seq, now })
        appended += 1
      }
      await tx.exec(`UPDATE ${tx.table('rewards_sync_cursor')}
        SET "backfillThrough"=:backfillThrough,"capturedThrough"=:capturedThrough,"updatedAt"=:now WHERE "idStore"=:store`, {
        store: this.store, now, backfillThrough: plan.backfillThrough,
        capturedThrough: plan.caughtUp ? capturedThrough : current.capturedThrough
      })
      return appended
    })
  }

  /**
   * Oldest unacknowledged events, in sequence order. The watermark travels only when the batch drains
   * the outbox, so the authority receives it in the same request as every event captured before it.
   */
  async pending(limit: number = SYNC_MAX_BATCH): Promise<PendingBatch> {
    const now = this.clock().toISOString()
    return this.read(async tx => {
      const rows = await tx.query<{ envelope: string; nextAttemptAt: string }>(`SELECT "envelope","nextAttemptAt"
        FROM ${tx.table('rewards_sync_outbox')} WHERE "idStore"=:store AND "ackedAt" IS NULL
        ORDER BY "seq" LIMIT :limit`, { store: this.store, limit: limit + 1 })
      if (rows.length && rows[0].nextAttemptAt > now) return { events: [], watermark: null }
      const events = rows.slice(0, limit).map(r => JSON.parse(r.envelope) as SaleSyncEvent)
      const cursor = await this.cursor(tx)
      const drained = rows.length <= limit
      const watermark = drained && cursor?.capturedThrough
        ? { coverageFrom: cursor.coverageFrom, capturedThrough: cursor.capturedThrough }
        : null
      return { events, watermark }
    })
  }

  /** Marks acknowledged events. Unknown ids are ignored; unacknowledged events stay pending. */
  async acknowledge(acks: SyncAck[]): Promise<number> {
    const now = this.clock().toISOString()
    return this.repository.transaction(async tx => {
      let count = 0
      for (const ack of acks) {
        const rows = await tx.query(`SELECT "seq" FROM ${tx.table('rewards_sync_outbox')}
          WHERE "idStore"=:store AND "eventId"=:eventId AND "ackedAt" IS NULL`, { store: this.store, eventId: ack.eventId })
        if (!rows.length) continue
        await tx.exec(`UPDATE ${tx.table('rewards_sync_outbox')} SET "ackedAt"=:now,"ackStatus"=:status,"lastError"=NULL
          WHERE "idStore"=:store AND "eventId"=:eventId`, { store: this.store, eventId: ack.eventId, status: ack.status, now })
        count += 1
      }
      return count
    })
  }

  /** Exponential backoff from 30 s up to 1 h for every pending event of the failed batch. */
  async failed(events: SaleSyncEvent[], code: string): Promise<void> {
    if (!events.length) return
    const now = this.clock()
    await this.repository.transaction(async tx => {
      for (const event of events) {
        await tx.exec(`UPDATE ${tx.table('rewards_sync_outbox')}
          SET "attempts"=MIN("attempts"+1,30),"lastError"=:code,
              "nextAttemptAt"=strftime('%Y-%m-%dT%H:%M:%fZ', :now, '+' || MIN(30 * (1 << MIN("attempts",7)), 3600) || ' seconds')
          WHERE "idStore"=:store AND "eventId"=:eventId AND "ackedAt" IS NULL`,
        { store: this.store, eventId: event.eventId, code: code.slice(0, 120), now: now.toISOString() })
      }
    })
  }

  async stats(): Promise<{ pending: number; quarantined: number; capturedThrough: string | null }> {
    return this.read(async tx => {
      const [row] = await tx.query<{ pending: number; quarantined: number }>(`SELECT
          SUM(CASE WHEN "ackedAt" IS NULL THEN 1 ELSE 0 END) AS "pending",
          SUM(CASE WHEN "ackStatus"='QUARANTINED' THEN 1 ELSE 0 END) AS "quarantined"
        FROM ${tx.table('rewards_sync_outbox')} WHERE "idStore"=:store`, { store: this.store })
      return { pending: Number(row?.pending ?? 0), quarantined: Number(row?.quarantined ?? 0), capturedThrough: (await this.cursor(tx))?.capturedThrough ?? null }
    })
  }
}
