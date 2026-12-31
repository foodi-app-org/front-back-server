import { createHash } from 'node:crypto'

import {
 ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED, type RefundFact, type SaleFacts,settleSale
} from '../../sales/domain/sale-settlement'

/**
 * Sale facts exchanged between a local installation and the central authority.
 * Every event carries the FULL current facts of one sale (state transfer, not a delta):
 * duplicates and reordering are resolved by the aggregate version, and a lost event is
 * repaired by any later snapshot of the same sale.
 */
export const SYNC_SCHEMA_VERSION = 1
export const SYNC_MAX_BATCH = 50
export const SALE_EVENT_TYPES = ['sale.completed', 'sale.cancelled', 'sale.refund.completed'] as const
export type SaleEventType = typeof SALE_EVENT_TYPES[number]
export type SyncAckStatus = 'ACCEPTED' | 'DUPLICATE' | 'STALE' | 'QUARANTINED'

type RefundPayload = Omit<RefundFact, 'amountMinor' | 'cancelledAt'> & { amountMinor: string; cancelledAt: string | null }
export type SalePayload = Omit<SaleFacts, 'originalMinor' | 'refunds'> & { originalMinor: string; refunds: RefundPayload[] }

export type SaleSyncEvent = {
  eventId: string
  type: SaleEventType
  schemaVersion: number
  merchantId: string
  installationId: string
  aggregateType: 'sale'
  aggregateId: string
  /** Per-store monotonic sequence of the emitting installation. */
  aggregateVersion: number
  occurredAt: string
  recordedAt: string
  idempotencyKey: string
  payload: SalePayload
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const MINOR = /^(0|[1-9]\d{0,17})$/
const REFUND_STATUS = new Set(['PENDING_EXTERNAL', 'COMPLETED', 'CANCELLED'])

export const isSyncId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)
const isIso = (value: unknown): value is string => typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value))
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** Refunds sorted by a stable key so the hash does not depend on query order. */
export function salePayload(facts: SaleFacts): SalePayload {
  const refunds = facts.refunds.map(r => ({
    status: r.status, amountMinor: r.amountMinor.toString(), units: r.units,
    confirmedAt: r.confirmedAt, cancelledAt: r.cancelledAt ?? null, requestedAt: r.requestedAt
  })).sort((a, b) => `${a.requestedAt}|${a.status}|${a.amountMinor}|${a.confirmedAt}`.localeCompare(`${b.requestedAt}|${b.status}|${b.amountMinor}|${b.confirmedAt}`))

  return {
    saleId: facts.saleId, saleReference: facts.saleReference, orderState: facts.orderState, createdAt: facts.createdAt,
    originalMinor: facts.originalMinor.toString(), soldUnits: facts.soldUnits, refunds
  }
}

export function payloadHash(payload: SalePayload): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function payloadFacts(payload: SalePayload): SaleFacts {
  return {
    ...payload,
    originalMinor: BigInt(payload.originalMinor),
    refunds: payload.refunds.map(r => ({ ...r, amountMinor: BigInt(r.amountMinor) }))
  }
}

export function saleEventType(facts: SaleFacts): SaleEventType {
  const { state } = settleSale(facts)

  if (state === 'CANCELLED') return 'sale.cancelled'

  return state === 'PARTIALLY_REFUNDED' || state === 'FULLY_REFUNDED' ? 'sale.refund.completed' : 'sale.completed'
}

function validPayload(value: unknown): value is SalePayload {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>

  if (!isSyncId(p.saleId) || typeof p.saleReference !== 'string' || p.saleReference.length > 100) return false
  if (p.orderState !== ORDER_STATE_CONCLUDED && p.orderState !== ORDER_STATE_REJECTED) return false
  if (!isIso(p.createdAt) || typeof p.originalMinor !== 'string' || !MINOR.test(p.originalMinor) || !isCount(p.soldUnits)) return false
  if (!Array.isArray(p.refunds) || p.refunds.length > 200) return false

  return p.refunds.every((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return false
    const r = raw as Record<string, unknown>

    if (!REFUND_STATUS.has(String(r.status)) || typeof r.amountMinor !== 'string' || !MINOR.test(r.amountMinor) || !isCount(r.units)) return false
    if (!isIso(r.requestedAt) || (r.confirmedAt !== null && !isIso(r.confirmedAt)) || (r.cancelledAt !== null && !isIso(r.cancelledAt))) return false

    return r.status !== 'COMPLETED' || r.confirmedAt !== null
  })
}

export type ParsedSyncEvent =
  | { ok: true; event: SaleSyncEvent }
  | { ok: false; eventId: string | null; reason: string }

/**
 * Validates an untrusted event against the authenticated installation and merchant.
 * Identity (who sent it) is checked by the caller; this checks the commercial fact itself.
 */
export function parseSaleSyncEvent(raw: unknown, merchantId: string, installationId: string): ParsedSyncEvent {
  if (!raw || typeof raw !== 'object') return { ok: false, eventId: null, reason: 'EVENT_NOT_OBJECT' }
  const e = raw as Record<string, unknown>
  const eventId = isSyncId(e.eventId) ? e.eventId : null
  const fail = (reason: string): ParsedSyncEvent => ({ ok: false, eventId, reason })

  if (!eventId) return fail('EVENT_ID_INVALID')
  if (e.schemaVersion !== SYNC_SCHEMA_VERSION) return fail('SCHEMA_VERSION_UNSUPPORTED')
  if (e.merchantId !== merchantId || e.installationId !== installationId) return fail('IDENTITY_MISMATCH')
  if (!SALE_EVENT_TYPES.includes(e.type as SaleEventType) || e.aggregateType !== 'sale') return fail('TYPE_UNSUPPORTED')
  if (!Number.isSafeInteger(e.aggregateVersion) || (e.aggregateVersion as number) < 1) return fail('VERSION_INVALID')
  if (!isIso(e.occurredAt) || !isIso(e.recordedAt)) return fail('TIMESTAMP_INVALID')
  if (!validPayload(e.payload)) return fail('PAYLOAD_INVALID')
  const payload = e.payload

  if (e.aggregateId !== payload.saleId) return fail('AGGREGATE_MISMATCH')
  const facts = payloadFacts(payload)

  if (saleEventType(facts) !== e.type) return fail('TYPE_MISMATCH')
  const expectedKey = saleIdempotencyKey(installationId, payload.saleId, e.aggregateVersion as number)

  if (e.idempotencyKey !== expectedKey) return fail('IDEMPOTENCY_KEY_INVALID')

  return { ok: true, event: e as unknown as SaleSyncEvent }
}

export const saleIdempotencyKey = (installationId: string, saleId: string, version: number): string =>
  `${installationId}:sale:${saleId}:${version}`
