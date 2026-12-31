import { Transport } from '../domain/types'

/** PRINTED is never emitted: no current transport gives physical evidence. CANCELLED is reserved. */
export type JobState = 'QUEUED' | 'ENCODING' | 'SENDING' | 'ACCEPTED' | 'SIMULATED' | 'FAILED' | 'UNKNOWN'
const terminal: ReadonlySet<JobState> = new Set(['ACCEPTED', 'SIMULATED', 'FAILED', 'UNKNOWN'])
const allowed: Record<JobState, readonly JobState[]> = {
  QUEUED: ['ENCODING', 'FAILED'],
  ENCODING: ['SENDING', 'FAILED'],
  SENDING: ['ACCEPTED', 'SIMULATED', 'FAILED', 'UNKNOWN'],
  ACCEPTED: [], SIMULATED: [], FAILED: [], UNKNOWN: []
}

/** Metadata only: never the ticket content. */
export interface JobRecord {
  id: string
  printer: string
  transport?: Transport
  state: JobState
  commands: number
  bytes?: number
  encodeMs?: number
  sendMs?: number
  error?: string
  reference?: string
  idempotencyKey?: string
  createdAt: number
  updatedAt: number
}

export interface Metrics {
  received: number
  accepted: number
  simulated: number
  failed: number
  unknown: number
  latencyMsTotal: number
  latencyMsMax: number
  errorsByCode: Record<string, number>
  errorsByTransport: Record<string, number>
}

export class JobRegistry {
  private readonly jobs = new Map<string, JobRecord>()

  readonly metrics: Metrics = { received: 0, accepted: 0, simulated: 0, failed: 0, unknown: 0, latencyMsTotal: 0, latencyMsMax: 0, errorsByCode: {}, errorsByTransport: {} }

  constructor(private readonly capacity = 500) {}

  create(id: string, printer: string, commands: number, idempotencyKey?: string): JobRecord {
    const now = Date.now()
    const job: JobRecord = { id, printer, state: 'QUEUED', commands, idempotencyKey, createdAt: now, updatedAt: now }

    this.jobs.set(id, job)
    this.metrics.received++
    while (this.jobs.size > this.capacity) {
      const oldest = this.jobs.keys().next().value as string

      this.jobs.delete(oldest)
    }

    return job
  }

  transition(id: string, state: JobState, patch: Partial<Omit<JobRecord, 'id' | 'state'>> = {}): JobRecord | undefined {
    const job = this.jobs.get(id)

    if (!job) return undefined
    if (!allowed[job.state].includes(state)) throw Error(`Invalid job transition ${job.state} -> ${state}`)
    Object.assign(job, patch, { state, updatedAt: Date.now() })
    if (terminal.has(state)) {
      const latency = job.updatedAt - job.createdAt

      this.metrics.latencyMsTotal += latency
      this.metrics.latencyMsMax = Math.max(this.metrics.latencyMsMax, latency)
      if (state === 'ACCEPTED') this.metrics.accepted++
      else if (state === 'SIMULATED') this.metrics.simulated++
      else if (state === 'UNKNOWN') this.metrics.unknown++
      else this.metrics.failed++
      if (job.error) {
        this.metrics.errorsByCode[job.error] = (this.metrics.errorsByCode[job.error] ?? 0) + 1
        if (job.transport) this.metrics.errorsByTransport[job.transport] = (this.metrics.errorsByTransport[job.transport] ?? 0) + 1
      }
    }

    return job
  }

  get(id: string): JobRecord | undefined { const j = this.jobs.get(id)

 return j && { ...j } }
}
