import {
 createHash, randomBytes, randomUUID, timingSafeEqual
} from 'node:crypto'

import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { bogotaMonthKey, rewardsMonth } from '../domain/monthly-period'
import {
 isSyncId, parseSaleSyncEvent, SYNC_MAX_BATCH, type SyncAckStatus
} from '../domain/sync-events'
import { type CentralStatus,RewardsProgramService } from './program-service'

export type SyncBatchInput = {
  installationId: string
  token: string
  events: unknown[]
  watermark?: { coverageFrom?: unknown; capturedThrough?: unknown } | null
}
export type SyncBatchAck = { eventId: string | null; status: SyncAckStatus; reason: string | null }
export type SyncInstallation = {
  installationId: string; label: string; status: 'ACTIVE' | 'REVOKED'; createdBy: string; createdAt: string
  revokedAt: string | null; coverageFrom: string | null; watermark: string | null; lastSeenAt: string | null
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex')
const ENVELOPE_LIMIT = 16_000

export class SyncAuthenticationError extends Error {
  constructor() { super('REWARDS_SYNC_UNAUTHENTICATED') }
}

/**
 * Central inbox. Installation authentication and fact validation are separate steps:
 * a valid credential only proves the sender; each event is still validated against its
 * merchant, installation, schema and the settlement rules before it changes the projection.
 * The whole batch (inbox rows, projection and watermark) commits in one SQLite transaction,
 * and the acknowledgements are returned only after that commit.
 */
export class RewardsSyncInbox {
  constructor(private readonly repository: CashRepository, private readonly clock: () => Date = () => new Date()) {}

  private get store(): string { return this.repository.idStore }

  async register(actorId: string, label: string): Promise<{ installationId: string; token: string }> {
    const clean = typeof label === 'string' ? label.trim() : ''

    if (!clean || clean.length > 80 || !actorId) throw new Error('REWARDS_INVALID_INPUT')
    const installationId = randomUUID()
    const token = randomBytes(32).toString('base64url')

    await this.repository.transaction(tx => tx.exec(`INSERT INTO ${tx.table('rewards_sync_installations')}
      ("idStore","installationId","label","tokenHash","status","createdBy","createdAt")
      VALUES (:store,:installationId,:label,:tokenHash,'ACTIVE',:actorId,:now)`, {
      store: this.store, installationId, label: clean, tokenHash: hashToken(token), actorId, now: this.clock().toISOString()
    }))

    return { installationId, token }
  }

  async revoke(actorId: string, installationId: string): Promise<boolean> {
    if (!isSyncId(installationId) || !actorId) throw new Error('REWARDS_INVALID_INPUT')

    return this.repository.transaction(async tx => {
      const rows = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_sync_installations')}
        WHERE "idStore"=:store AND "installationId"=:installationId`, { store: this.store, installationId })

      if (!rows.length) throw new Error('REWARDS_SYNC_INSTALLATION_NOT_FOUND')
      if (rows[0].status === 'REVOKED') return true
      await tx.exec(`UPDATE ${tx.table('rewards_sync_installations')} SET "status"='REVOKED',"revokedBy"=:actorId,"revokedAt"=:now
        WHERE "idStore"=:store AND "installationId"=:installationId`,
      { store: this.store, installationId, actorId, now: this.clock().toISOString() })

      return true
    })
  }

  async installations(): Promise<SyncInstallation[]> {
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(tx => tx.query<SyncInstallation>(`SELECT "installationId","label","status","createdBy","createdAt",
        "revokedAt","coverageFrom","watermark","lastSeenAt"
      FROM ${tx.table('rewards_sync_installations')} WHERE "idStore"=:store ORDER BY "createdAt","installationId"`, { store: this.store }))
  }

  private async authenticate(tx: TransactionPort, installationId: string, token: string): Promise<void> {
    if (!isSyncId(installationId) || typeof token !== 'string' || token.length < 20 || token.length > 200) throw new SyncAuthenticationError()
    const [row] = await tx.query<{ tokenHash: string; status: string }>(`SELECT "tokenHash","status"
      FROM ${tx.table('rewards_sync_installations')} WHERE "idStore"=:store AND "installationId"=:installationId`,
    { store: this.store, installationId })
    const expected = Buffer.from(row?.tokenHash ?? hashToken(randomUUID()), 'hex')
    const actual = Buffer.from(hashToken(token), 'hex')

    if (!row || row.status !== 'ACTIVE' || !timingSafeEqual(expected, actual)) throw new SyncAuthenticationError()
  }

  /** Authenticated read for an installation: official program and achievements confirmed centrally. */
  async status(installationId: string, token: string): Promise<CentralStatus> {
    const program = new RewardsProgramService(this.repository, this.clock)
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => {
      await this.authenticate(tx, installationId, token)

      return program.centralStatus(tx)
    })
  }

  async accept(input: SyncBatchInput): Promise<SyncBatchAck[]> {
    if (!Array.isArray(input.events) || input.events.length > SYNC_MAX_BATCH) throw new Error('REWARDS_SYNC_BATCH_INVALID')
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      // The first statement is a write: it takes the SQLite lock before anything is read.
      await tx.exec(`UPDATE ${tx.table('rewards_sync_installations')} SET "lastSeenAt"="lastSeenAt"
        WHERE "idStore"=:store AND "installationId"=:installationId`, { store: this.store, installationId: String(input.installationId) })
      await this.authenticate(tx, input.installationId, input.token)
      const acks: SyncBatchAck[] = []

      for (const raw of input.events) acks.push(await this.acceptOne(tx, input.installationId, raw, now))

      const mark = input.watermark
      const watermarkValid = mark && typeof mark.coverageFrom === 'string' && ISO.test(mark.coverageFrom) &&
        typeof mark.capturedThrough === 'string' && ISO.test(mark.capturedThrough) && mark.capturedThrough <= now

      await tx.exec(`UPDATE ${tx.table('rewards_sync_installations')}
        SET "lastSeenAt"=:now,
            "coverageFrom"=CASE WHEN :valid THEN :coverageFrom ELSE "coverageFrom" END,
            "watermark"=CASE WHEN :valid AND (COALESCE("watermark",'') < :capturedThrough) THEN :capturedThrough ELSE "watermark" END
        WHERE "idStore"=:store AND "installationId"=:installationId`, {
        store: this.store, installationId: input.installationId, now, valid: watermarkValid ? 1 : 0,
        coverageFrom: watermarkValid ? mark.coverageFrom : null, capturedThrough: watermarkValid ? mark.capturedThrough : null
      })

      return acks
    })
  }

  private async acceptOne(tx: TransactionPort, installationId: string, raw: unknown, now: string): Promise<SyncBatchAck> {
    const store = this.store
    const rawId = raw && typeof raw === 'object' ? (raw as { eventId?: unknown }).eventId : null

    if (isSyncId(rawId)) {
      const [previous] = await tx.query<{ status: SyncAckStatus; reason: string | null }>(`SELECT "status","reason"
        FROM ${tx.table('rewards_sync_inbox')} WHERE "idStore"=:store AND "installationId"=:installationId AND "eventId"=:eventId`,
      { store, installationId, eventId: rawId })

      // A retry after a lost acknowledgement receives the stored result; nothing is applied twice.
      if (previous) return { eventId: rawId, status: previous.status, reason: previous.reason }
    }

    const envelope = JSON.stringify(raw ?? null).slice(0, ENVELOPE_LIMIT)
    const record = (eventId: string, status: SyncAckStatus, reason: string | null, event?: { aggregateId: string; aggregateVersion: number; type: string; schemaVersion: number }) => tx.exec(`
      INSERT INTO ${tx.table('rewards_sync_inbox')}
        ("idStore","installationId","eventId","aggregateId","aggregateVersion","type","schemaVersion","status","reason","envelope","receivedAt")
      VALUES (:store,:installationId,:eventId,:aggregateId,:aggregateVersion,:type,:schemaVersion,:status,:reason,:envelope,:now)`, {
      store, installationId, eventId, status, reason, envelope, now,
      aggregateId: event?.aggregateId ?? null, aggregateVersion: event?.aggregateVersion ?? null,
      type: event?.type ?? null, schemaVersion: event?.schemaVersion ?? null
    })
    const parsed = parseSaleSyncEvent(raw, store, installationId)

    if (!parsed.ok) {
      // Incompatible or invalid payloads stay in durable quarantine; they are never applied silently.
      if (parsed.eventId) await record(parsed.eventId, 'QUARANTINED', parsed.reason)

      return { eventId: parsed.eventId, status: 'QUARANTINED', reason: parsed.reason }
    }
    const event = parsed.event
    const [sameVersion] = await tx.query<{ eventId: string }>(`SELECT "eventId" FROM ${tx.table('rewards_sync_inbox')}
      WHERE "idStore"=:store AND "installationId"=:installationId AND "aggregateId"=:aggregateId AND "aggregateVersion"=:version`,
    { store, installationId, aggregateId: event.aggregateId, version: event.aggregateVersion })

    if (sameVersion) return { eventId: event.eventId, status: 'DUPLICATE', reason: 'BUSINESS_KEY_REPLAYED' }

    const [projection] = await tx.query<{ installationId: string; aggregateVersion: number }>(`SELECT "installationId","aggregateVersion"
      FROM ${tx.table('rewards_synced_sales')} WHERE "idStore"=:store AND "saleId"=:saleId`, { store, saleId: event.aggregateId })
    let status: SyncAckStatus = 'ACCEPTED'
    let reason: string | null = null

    if (projection && projection.installationId !== installationId) {
      status = 'QUARANTINED'
      reason = 'SALE_OWNER_CONFLICT'
    } else if (projection && Number(projection.aggregateVersion) >= event.aggregateVersion) {
      status = 'STALE'
      reason = 'NEWER_VERSION_APPLIED'
    }
    await record(event.eventId, status, reason, event)
    if (status !== 'ACCEPTED') return { eventId: event.eventId, status, reason }

    await tx.exec(`INSERT INTO ${tx.table('rewards_synced_sales')}
        ("idStore","saleId","installationId","aggregateVersion","saleCreatedAt","orderState","factsJson","eventId","receivedAt")
      VALUES (:store,:saleId,:installationId,:version,:createdAt,:orderState,:facts,:eventId,:now)
      ON CONFLICT ("idStore","saleId") DO UPDATE SET "aggregateVersion"=EXCLUDED."aggregateVersion",
        "orderState"=EXCLUDED."orderState","factsJson"=EXCLUDED."factsJson","eventId"=EXCLUDED."eventId","receivedAt"=EXCLUDED."receivedAt"`, {
      store, saleId: event.aggregateId, installationId, version: event.aggregateVersion, createdAt: event.payload.createdAt,
      orderState: event.payload.orderState, facts: JSON.stringify(event.payload), eventId: event.eventId, now
    })
    // A fact for an already closed month brings its recalculation forward; open months wait for the close.
    const month = bogotaMonthKey(new Date(event.payload.createdAt))

    if (rewardsMonth(month).endAt <= now) {
      await tx.exec(`UPDATE ${tx.table('rewards_reconcile_jobs')} SET "dueAt"=:now
        WHERE "idStore"=:store AND "monthKey"=:month AND "leaseId" IS NULL AND "dueAt" > :now`, { store, month, now })
    }

    return { eventId: event.eventId, status, reason }
  }
}
