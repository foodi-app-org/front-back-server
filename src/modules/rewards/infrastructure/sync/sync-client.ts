import {
 isSyncId, type SaleSyncEvent, type SyncAckStatus
} from '../../domain/sync-events'
import type {
 RewardsSyncOutbox, SyncAck, SyncWatermark
} from './sync-outbox'

export type SyncLink = { storeId: string; installationId: string; token: string }
export type SyncRequest = { merchantId: string; installationId: string; events: SaleSyncEvent[]; watermark: SyncWatermark | null }
export type CentralStatus = { program: { version: number; definitionJson: string } | null; confirmed: string[]; level?: { code: string; xp: string } | null }
export interface SyncTransport {
  /** Resolves with the authority acknowledgements; rejects on any network, HTTP or contract failure. */
  send(link: SyncLink, request: SyncRequest): Promise<SyncAck[]>
  /** Official program and centrally confirmed achievements; optional for older transports. */
  status?(link: SyncLink): Promise<CentralStatus>
}
export interface CentralStatusSink { applyCentral(status: CentralStatus): Promise<unknown> }
export const STATUS_PATH = '/api/rewards/sync/v1/status'

const BATCHES_PER_PASS = 5
const ACK_STATUSES = new Set<SyncAckStatus>(['ACCEPTED', 'DUPLICATE', 'STALE', 'QUARANTINED'])

export const SYNC_PATH = '/api/rewards/sync/v1/batches'

export class SyncTransportError extends Error {}

export class HttpSyncTransport implements SyncTransport {
  constructor(private readonly baseUrl: string, private readonly timeoutMs: number = 15_000) {
    const url = new URL(baseUrl)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)

    if (url.protocol !== 'https:' && !loopback) throw new Error('REWARDS_SYNC_URL_INSECURE')
  }

  async send(link: SyncLink, request: SyncRequest): Promise<SyncAck[]> {
    const response = await fetch(new URL(SYNC_PATH, this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${link.token}` },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.timeoutMs)
    }).catch(() => { throw new SyncTransportError('NETWORK') })

    if (!response.ok) throw new SyncTransportError(`HTTP_${response.status}`)
    const body = await response.json().catch(() => null) as { acks?: unknown } | null

    if (!body || !Array.isArray(body.acks)) throw new SyncTransportError('CONTRACT')

    return body.acks.filter((a): a is SyncAck => Boolean(a) && isSyncId((a as SyncAck).eventId) && ACK_STATUSES.has((a as SyncAck).status))
  }

  async status(link: SyncLink): Promise<CentralStatus> {
    const response = await fetch(new URL(STATUS_PATH, this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${link.token}` },
      body: JSON.stringify({ merchantId: link.storeId, installationId: link.installationId }),
      signal: AbortSignal.timeout(this.timeoutMs)
    }).catch(() => { throw new SyncTransportError('NETWORK') })

    if (!response.ok) throw new SyncTransportError(`HTTP_${response.status}`)

    return parseCentralStatus(await response.json().catch(() => null))
  }
}

export function parseCentralStatus(body: unknown): CentralStatus {
  const value = body as Partial<CentralStatus> | null

  if (!value || !Array.isArray(value.confirmed)) throw new SyncTransportError('CONTRACT')
  const program = value.program

  if (program !== null && (!program || !Number.isSafeInteger(program.version) || typeof program.definitionJson !== 'string')) throw new SyncTransportError('CONTRACT')
  const level = value.level && typeof value.level.code === 'string' && typeof value.level.xp === 'string' ? { code: value.level.code, xp: value.level.xp } : null

  return { program: program ?? null, confirmed: value.confirmed.filter((c): c is string => typeof c === 'string'), level }
}

export function parseSyncLinks(raw: string | undefined): SyncLink[] {
  if (!raw) return []
  let value: unknown

  try { value = JSON.parse(raw) } catch { throw new Error('REWARDS_SYNC_LINKS_INVALID') }
  if (!Array.isArray(value)) throw new Error('REWARDS_SYNC_LINKS_INVALID')

  return value.map(item => {
    const link = item as Partial<SyncLink>

    if (!isSyncId(link.storeId) || !isSyncId(link.installationId) || typeof link.token !== 'string' || link.token.length < 20) {
      throw new Error('REWARDS_SYNC_LINKS_INVALID')
    }

    return { storeId: link.storeId, installationId: link.installationId, token: link.token }
  })
}

/** Capture, then send up to `BATCHES_PER_PASS` batches. Failures leave events pending with backoff. */
export async function syncOnce(outbox: RewardsSyncOutbox, transport: SyncTransport, link: SyncLink, central?: CentralStatusSink): Promise<{ captured: number; acknowledged: number }> {
  const captured = await outbox.capture()
  let acknowledged = 0

  for (let i = 0; i < BATCHES_PER_PASS; i++) {
    const batch = await outbox.pending()

    if (!batch.events.length && !batch.watermark) break
    try {
      const acks = await transport.send(link, { merchantId: link.storeId, installationId: link.installationId, ...batch })

      acknowledged += await outbox.acknowledge(acks.filter(a => batch.events.some(e => e.eventId === a.eventId)))
      if (!batch.events.length) break // watermark-only heartbeat
    } catch (error) {
      await outbox.failed(batch.events, error instanceof SyncTransportError ? error.message : 'UNEXPECTED')
      break
    }
  }
  if (central && transport.status) {
    // Pull failures are not fatal: the last confirmed state stays in force until the next pass.
    try { await central.applyCentral(await transport.status(link)) } catch { /* retried next pass */ }
  }

  return { captured, acknowledged }
}
