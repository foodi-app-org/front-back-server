import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { RewardsCoinWallet } from './coin-wallet'

export type DeliveryOutcome = { status: 'DELIVERED' | 'PENDING' | 'REJECTED'; reference: string | null; reason?: string | null }
export type DeliveryRequest = { idempotencyKey: string; merchantId: string; redemptionId: string; sku: string }

/** External fulfilment port. Implementations must treat idempotencyKey as the deduplication key. */
export interface DeliveryProvider {
  readonly name: string
  submit(request: DeliveryRequest): Promise<DeliveryOutcome>
  check(reference: string): Promise<DeliveryOutcome>
}

export type Delivery = {
  redemptionId: string; provider: string; sku: string
  status: 'QUEUED' | 'SUBMITTING' | 'SUBMITTED' | 'DELIVERED' | 'FAILED' | 'CANCELLED'
  attempts: number; nextAttemptAt: string; providerReference: string | null; lastError: string | null
  createdAt: string; updatedAt: string; deliveredAt: string | null; reconciledAt: string | null
}

const SYSTEM = 'system:rewards-delivery'
const MAX_ATTEMPTS = 8
const LEASE_MS = 2 * 60_000
const backoff = (attempts: number): number => Math.min(60 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1))
const plus = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString()
const safeError = (error: unknown): string => (error instanceof Error ? error.message : 'ERROR').replace(/[^\w:.-]/g, '_').slice(0, 120)

/**
 * Delivers EXTERNAL redemptions. Network calls never run inside a database transaction:
 * a job is leased (SUBMITTING + lease deadline) in one transaction, the provider is called,
 * and the outcome is applied in a second transaction together with the redemption resolution.
 * A crash after the provider call is safe: the lease expires and the retry carries the same
 * idempotency key (the redemption id), so the provider returns the original result.
 */
export class RewardsDeliveries {
  private readonly wallet: RewardsCoinWallet

  constructor(private readonly repository: CashRepository, private readonly provider: DeliveryProvider | null, private readonly clock: () => Date = () => new Date()) {
    this.wallet = new RewardsCoinWallet(repository, provider?.name ?? null)
  }

  private get store(): string { return this.repository.idStore }

  list(): Promise<Delivery[]> {
    const work = (tx: TransactionPort) => tx.query<Delivery>(`SELECT "redemptionId","provider","sku","status","attempts","nextAttemptAt","providerReference","lastError","createdAt","updatedAt","deliveredAt","reconciledAt"
      FROM ${tx.table('rewards_deliveries')} WHERE "idStore"=:store ORDER BY "createdAt" DESC LIMIT 100`, { store: this.store })

    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  /** Operator retry of a FAILED delivery (same idempotency key). */
  async retry(actorId: string, redemptionId: string): Promise<boolean> {
    if (!actorId || typeof redemptionId !== 'string' || redemptionId.length > 36) throw new Error('REWARDS_INVALID_INPUT')
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      const [row] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_deliveries')} WHERE "idStore"=:store AND "redemptionId"=:id`, { store: this.store, id: redemptionId })

      if (!row) throw new Error('REWARDS_DELIVERY_NOT_FOUND')
      if (row.status !== 'FAILED') throw new Error('REWARDS_DELIVERY_STATE')
      await tx.exec(`UPDATE ${tx.table('rewards_deliveries')} SET "status"=CASE WHEN "providerReference" IS NULL THEN 'QUEUED' ELSE 'SUBMITTED' END,
          "attempts"=0,"nextAttemptAt"=:now,"lastError"=NULL,"updatedAt"=:now WHERE "idStore"=:store AND "redemptionId"=:id`, { store: this.store, id: redemptionId, now })

      return true
    })
  }

  /** One pass over due jobs. */
  async run(limit = 20): Promise<{ delivered: number; pending: number; failed: number; reconciled: number }> {
    const result = { delivered: 0, pending: 0, failed: 0, reconciled: 0 }

    if (!this.provider) return result
    const now = this.clock().toISOString()
    const leased = await this.repository.transaction(async tx => {
      await this.wallet.lockBalance(tx)
      const due = await tx.query<Delivery>(`SELECT * FROM ${tx.table('rewards_deliveries')} WHERE "idStore"=:store
          AND (("status" IN ('QUEUED','SUBMITTED','SUBMITTING') AND "nextAttemptAt"<=:now) OR ("status"='DELIVERED' AND "reconciledAt" IS NULL AND "nextAttemptAt"<=:now))
        ORDER BY "nextAttemptAt" LIMIT :limit`, { store: this.store, now, limit })

      for (const job of due) {
        const status = job.status === 'QUEUED' ? 'SUBMITTING' : job.status

        await tx.exec(`UPDATE ${tx.table('rewards_deliveries')} SET "status"=:status,"attempts"="attempts"+1,"nextAttemptAt"=:lease,"updatedAt"=:now
          WHERE "idStore"=:store AND "redemptionId"=:id`, { store: this.store, id: job.redemptionId, status, lease: plus(now, LEASE_MS), now })
      }

      return due.map(job => ({ ...job, attempts: Number(job.attempts) + 1, status: job.status === 'QUEUED' ? 'SUBMITTING' as const : job.status }))
    })

    for (const job of leased) {
      let outcome: DeliveryOutcome | null = null
      let error: string | null = null

      try {
        outcome = job.providerReference
          ? await this.provider.check(job.providerReference)
          : await this.provider.submit({ idempotencyKey: job.redemptionId, merchantId: this.store, redemptionId: job.redemptionId, sku: job.sku })
      } catch (e) { error = safeError(e) }
      const applied = await this.apply(job, outcome, error)

      result[applied]++
    }

    return result
  }

  private async apply(job: Delivery, outcome: DeliveryOutcome | null, error: string | null): Promise<'delivered' | 'pending' | 'failed' | 'reconciled'> {
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      const balance = await this.wallet.lockBalance(tx)
      const set = (fields: string, params: Record<string, unknown>) => tx.exec(`UPDATE ${tx.table('rewards_deliveries')} SET ${fields},"updatedAt"=:now
        WHERE "idStore"=:store AND "redemptionId"=:id`, { store: this.store, id: job.redemptionId, now, ...params })
      const [current] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_deliveries')} WHERE "idStore"=:store AND "redemptionId"=:id`, { store: this.store, id: job.redemptionId })

      if (!current || current.status === 'CANCELLED') return 'failed'

      if (job.status === 'DELIVERED') {
        // Reconciliation of an already fulfilled redemption: confirm or flag for an operator.
        if (outcome?.status === 'DELIVERED') { await set('"reconciledAt"=:now,"nextAttemptAt"=:now', {})

 return 'reconciled' }
        const mismatch = error ? null : `RECONCILE_MISMATCH:${outcome?.status ?? 'UNKNOWN'}`

        await set('"lastError"=:err,"nextAttemptAt"=:next,"reconciledAt"=CASE WHEN :final THEN :now ELSE NULL END',
          { err: mismatch ?? error, next: plus(now, backoff(job.attempts)), final: mismatch ? 1 : 0 })

        return 'pending'
      }
      if (outcome?.status === 'DELIVERED') {
        const reference = (outcome.reference ?? job.providerReference ?? job.redemptionId).slice(0, 100)

        await set('"status"=\'DELIVERED\',"providerReference"=:ref,"deliveredAt"=:now,"lastError"=NULL,"attempts"=0,"nextAttemptAt"=:next', { ref: reference, next: plus(now, 60_000) })
        await this.wallet.resolveWithin(tx, balance, SYSTEM, job.redemptionId, 'FULFILLED', reference)

        return 'delivered'
      }
      if (outcome?.status === 'PENDING') {
        await set('"status"=\'SUBMITTED\',"providerReference"=COALESCE(:ref,"providerReference"),"lastError"=NULL,"nextAttemptAt"=:next',
          { ref: outcome.reference?.slice(0, 120) ?? null, next: plus(now, backoff(job.attempts)) })

        return 'pending'
      }
      // Rejected by the provider, or too many transport failures: an operator retries or cancels (refund).
      const reason = outcome?.status === 'REJECTED' ? `REJECTED:${(outcome.reason ?? '').slice(0, 100)}` : error ?? 'UNKNOWN'

      if (outcome?.status === 'REJECTED' || job.attempts >= MAX_ATTEMPTS) {
        await set('"status"=\'FAILED\',"lastError"=:err,"nextAttemptAt"=:now', { err: reason.slice(0, 120) })

        return 'failed'
      }
      await set('"status"=:status,"lastError"=:err,"nextAttemptAt"=:next',
        { status: job.providerReference ? 'SUBMITTED' : 'QUEUED', err: reason.slice(0, 120), next: plus(now, backoff(job.attempts)) })

      return 'pending'
    })
  }
}
