import { randomUUID } from 'node:crypto'

import type {
 CashRepository, Row, TransactionPort
} from '../../cash_management/domain/repositories/cash.repository'

export type Fulfillment = 'MANUAL' | 'EXTERNAL'
export type RewardCatalogItem = { id: string; name: string; cost: number; active: boolean; fulfillment: Fulfillment; providerSku: string | null }
type CatalogRow = RewardCatalogItem & { actorId: string }
export type Redemption = {
  id: string
  rewardId: string
  rewardName: string
  cost: number
  status: 'PENDING' | 'FULFILLED' | 'CANCELLED'
  actorId: string
  createdAt: string
  resolvedBy: string | null
  resolvedAt: string | null
  resolutionReference: string | null
}
export type CoinLedgerEntry = {
  id: string
  type: 'GRANT' | 'REDEEM' | 'REFUND' | 'CAMPAIGN' | 'REVERSAL'
  sourceId: string
  delta: number
  actorId: string
  reason: string | null
  createdAt: string
}
export type CoinGrant = {
  sourceId: string
  amount: number
  reason: string
  requestedBy: string
  requestedAt: string
  approvedBy: string | null
  approvedAt: string | null
}
const MAX_OPERATION = 1_000_000
const MAX_BALANCE = 1_000_000_000

function required(value: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('REWARDS_INVALID_INPUT')

  return value.trim()
}

function positiveCoins(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_OPERATION) throw new Error('REWARDS_INVALID_COINS')
}

export class RewardsCoinWallet {
  constructor(private readonly repository: CashRepository, private readonly deliveryProvider: string | null = null) {}

  private read<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  private scope(params: Row = {}): Row {
    return { ...params, store: this.repository.idStore }
  }

  /** Takes the SQLite write lock (first statement is a write) and returns the current balance. */
  async lockBalance(tx: TransactionPort): Promise<number> {
    await tx.exec(`
      INSERT INTO ${tx.table('rewards_coin_wallets')} ("idStore","balance") VALUES (:store,0)
      ON CONFLICT ("idStore") DO UPDATE SET "idStore"=EXCLUDED."idStore"
    `, this.scope())
    const [wallet] = await tx.query<{ balance: number }>(`
      SELECT "balance" FROM ${tx.table('rewards_coin_wallets')} WHERE "idStore"=:store
    `, this.scope())

    return wallet.balance
  }

  /** Posts inside the caller's transaction; lockBalance must have run first in that transaction. */
  async post(tx: TransactionPort, balance: number, entry: Omit<CoinLedgerEntry, 'id' | 'createdAt'>): Promise<void> {
    const next = balance + entry.delta

    if (next < 0) throw new Error('REWARDS_INSUFFICIENT_COINS')
    // Refunds reverse a previously posted debit. Keep space for all outstanding refunds.
    const [pending] = await tx.query<{ total: number | string }>(`
      SELECT COALESCE(SUM("cost"),0) AS "total" FROM ${tx.table('rewards_redemptions')}
      WHERE "idStore"=:store AND "status"='PENDING'
    `, this.scope())

    if (!Number.isSafeInteger(next) || next + Number(pending.total) > MAX_BALANCE) throw new Error('REWARDS_WALLET_LIMIT')
    await tx.exec(`
      INSERT INTO ${tx.table('rewards_coin_ledger')} ("id","idStore","type","sourceId","delta","actorId","reason","createdAt")
      VALUES (:id,:store,:type,:sourceId,:delta,:actorId,:reason,:createdAt)
    `, this.scope({ ...entry, id: randomUUID(), createdAt: new Date().toISOString() }))
    await tx.exec(`UPDATE ${tx.table('rewards_coin_wallets')} SET "balance"=:next WHERE "idStore"=:store`, this.scope({ next }))
  }

  async balance(): Promise<number> {
    const [row] = await this.read(tx => tx.query<{ balance: number }>(`
      SELECT "balance" FROM ${tx.table('rewards_coin_wallets')} WHERE "idStore"=:store
    `, this.scope()))

    return row?.balance ?? 0
  }

  history(): Promise<CoinLedgerEntry[]> {
    return this.read(tx => tx.query<CoinLedgerEntry>(`
      SELECT "id","type","sourceId","delta","actorId","reason","createdAt"
      FROM ${tx.table('rewards_coin_ledger')} WHERE "idStore"=:store ORDER BY "createdAt" DESC,"id" DESC LIMIT 100
    `, this.scope()))
  }

  private async loadGrant(tx: TransactionPort, sourceId: string): Promise<CoinGrant | null> {
    const [grant] = await tx.query<CoinGrant>(`
      SELECT "sourceId","amount","reason","requestedBy","requestedAt","approvedBy","approvedAt"
      FROM ${tx.table('rewards_coin_grants')} WHERE "idStore"=:store AND "sourceId"=:sourceId
    `, this.scope({ sourceId }))

    return grant ?? null
  }

  grants(): Promise<CoinGrant[]> {
    return this.read(tx => tx.query<CoinGrant>(`
      SELECT "sourceId","amount","reason","requestedBy","requestedAt","approvedBy","approvedAt"
      FROM ${tx.table('rewards_coin_grants')}
      WHERE "idStore"=:store ORDER BY "requestedAt" DESC,"sourceId" DESC LIMIT 100
    `, this.scope()))
  }

  async requestGrant(actorId: string, sourceId: string, amount: number, reason: string): Promise<CoinGrant> {
    actorId = required(actorId, 100)
    sourceId = required(sourceId, 100)
    reason = required(reason, 200)
    positiveCoins(amount)

    return this.repository.transaction(async tx => {
      await tx.exec(`
        INSERT INTO ${tx.table('rewards_coin_grants')} ("idStore","sourceId","amount","reason","requestedBy","requestedAt")
        VALUES (:store,:sourceId,:amount,:reason,:actorId,:at)
        ON CONFLICT ("idStore","sourceId") DO NOTHING
      `, this.scope({ sourceId, amount, reason, actorId, at: new Date().toISOString() }))
      const grant = await this.loadGrant(tx, sourceId)

      if (!grant || grant.amount !== amount || grant.reason !== reason || grant.requestedBy !== actorId) {
        throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')
      }

      return grant
    })
  }

  /** Approval and credit share the wallet transaction. The requester cannot approve a credit. */
  async approveGrant(actorId: string, sourceId: string): Promise<CoinGrant> {
    actorId = required(actorId, 100)
    sourceId = required(sourceId, 100)

    return this.repository.transaction(async tx => {
      const balance = await this.lockBalance(tx)
      const grant = await this.loadGrant(tx, sourceId)

      if (!grant) throw new Error('REWARDS_GRANT_NOT_FOUND')
      if (grant.requestedBy === actorId) throw new Error('REWARDS_SELF_APPROVAL')
      if (grant.approvedBy) return grant

      positiveCoins(grant.amount)
      await this.post(tx, balance, { type: 'GRANT', sourceId, delta: grant.amount, actorId, reason: grant.reason })
      const approvedAt = new Date().toISOString()

      await tx.exec(`
        UPDATE ${tx.table('rewards_coin_grants')} SET "approvedBy"=:actorId,"approvedAt"=:approvedAt
        WHERE "idStore"=:store AND "sourceId"=:sourceId
      `, this.scope({ actorId, approvedAt, sourceId }))

      return { ...grant, approvedBy: actorId, approvedAt }
    })
  }

  async catalog(): Promise<RewardCatalogItem[]> {
    const rows = await this.read(tx => tx.query<RewardCatalogItem>(`
      SELECT "id","name","cost","active","fulfillment","providerSku" FROM ${tx.table('rewards_redemption_catalog')}
      WHERE "idStore"=:store AND "active"=true ORDER BY "name","id" LIMIT 200
    `, this.scope()))

    return rows.map(row => ({ ...row, active: Boolean(row.active) }))
  }

  async createCatalogItem(actorId: string, key: string, name: string, cost: number, fulfillment: Fulfillment = 'MANUAL', providerSku: string | null = null): Promise<RewardCatalogItem> {
    actorId = required(actorId, 100)
    key = required(key, 100)
    name = required(name, 140)
    positiveCoins(cost)
    if (fulfillment !== 'MANUAL' && fulfillment !== 'EXTERNAL') throw new Error('REWARDS_INVALID_INPUT')
    providerSku = fulfillment === 'EXTERNAL' ? required(providerSku ?? '', 80) : null

    return this.repository.transaction(async tx => {
      await this.lockBalance(tx)
      await tx.exec(`
        INSERT INTO ${tx.table('rewards_redemption_catalog')} ("id","idStore","requestKey","name","cost","actorId","createdAt","fulfillment","providerSku")
        VALUES (:id,:store,:key,:name,:cost,:actorId,:at,:fulfillment,:providerSku) ON CONFLICT ("idStore","requestKey") DO NOTHING
      `, this.scope({ id: randomUUID(), key, name, cost, actorId, at: new Date().toISOString(), fulfillment, providerSku }))
      const [item] = await tx.query<CatalogRow>(`
        SELECT "id","name","cost","active","actorId","fulfillment","providerSku" FROM ${tx.table('rewards_redemption_catalog')}
        WHERE "idStore"=:store AND "requestKey"=:key
      `, this.scope({ key }))

      if (!item || item.cost !== cost || item.name !== name || item.actorId !== actorId || item.fulfillment !== fulfillment || (item.providerSku ?? null) !== providerSku) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

      return { id: item.id, name: item.name, cost: item.cost, active: Boolean(item.active), fulfillment: item.fulfillment, providerSku: item.providerSku ?? null }
    })
  }

  async deactivateCatalogItem(id: string, actorId: string): Promise<void> {
    actorId = required(actorId, 100)
    id = required(id, 36)

    return this.repository.transaction(async tx => {
      await this.lockBalance(tx)
      await tx.exec(`UPDATE ${tx.table('rewards_redemption_catalog')} SET "active"=false,"deactivatedBy"=:actorId,"deactivatedAt"=:at WHERE "idStore"=:store AND "id"=:id AND "active"=true`, this.scope({ id, actorId, at: new Date().toISOString() }))
    })
  }

  redemptions(): Promise<Redemption[]> {
    return this.read(tx => tx.query<Redemption>(`
      SELECT * FROM ${tx.table('rewards_redemptions')} WHERE "idStore"=:store ORDER BY "createdAt" DESC,"id" DESC LIMIT 100
    `, this.scope()))
  }

  async redeem(actorId: string, rewardId: string, key: string): Promise<Redemption> {
    actorId = required(actorId, 100)
    rewardId = required(rewardId, 36)
    key = required(key, 100)

    return this.repository.transaction(async tx => {
      const balance = await this.lockBalance(tx)
      const [existing] = await tx.query<Redemption>(`
        SELECT * FROM ${tx.table('rewards_redemptions')} WHERE "idStore"=:store AND "requestKey"=:key
      `, this.scope({ key }))

      if (existing) {
        if (existing.rewardId !== rewardId || existing.actorId !== actorId) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

        return existing
      }

      const [reward] = await tx.query<RewardCatalogItem>(`
        SELECT "name","cost","fulfillment","providerSku" FROM ${tx.table('rewards_redemption_catalog')}
        WHERE "idStore"=:store AND "id"=:rewardId AND "active"=true
      `, this.scope({ rewardId }))

      if (!reward) throw new Error('REWARDS_CATALOG_ITEM_UNAVAILABLE')
      positiveCoins(reward.cost)
      const redemption: Redemption = {
        id: randomUUID(), rewardId, rewardName: reward.name, cost: reward.cost, actorId,
        status: 'PENDING', createdAt: new Date().toISOString(), resolvedBy: null, resolvedAt: null, resolutionReference: null
      }

      await tx.exec(`
        INSERT INTO ${tx.table('rewards_redemptions')} ("id","idStore","requestKey","rewardId","rewardName","cost","status","actorId","createdAt")
        VALUES (:id,:store,:key,:rewardId,:rewardName,:cost,:status,:actorId,:createdAt)
      `, this.scope({ key, ...redemption }))
      await this.post(tx, balance, { type: 'REDEEM', sourceId: redemption.id, delta: -reward.cost, actorId, reason: null })
      if (reward.fulfillment === 'EXTERNAL') {
        // Queued in the same transaction as the debit: a redemption is never charged without its delivery job.
        await tx.exec(`
          INSERT INTO ${tx.table('rewards_deliveries')} ("idStore","redemptionId","provider","sku","status","attempts","nextAttemptAt","createdAt","updatedAt")
          VALUES (:store,:id,:provider,:sku,'QUEUED',0,:at,:at,:at)
        `, this.scope({ id: redemption.id, provider: this.deliveryProvider ?? 'unconfigured', sku: reward.providerSku, at: redemption.createdAt }))
      }

      return redemption
    })
  }

  async resolve(actorId: string, id: string, outcome: 'FULFILLED' | 'CANCELLED', reference: string): Promise<Redemption> {
    actorId = required(actorId, 100)
    id = required(id, 36)
    reference = required(reference, 100)
    if (outcome !== 'FULFILLED' && outcome !== 'CANCELLED') throw new Error('REWARDS_INVALID_INPUT')

    return this.repository.transaction(async tx => {
      const balance = await this.lockBalance(tx)
      const [delivery] = await tx.query<{ status: string }>(`
        SELECT "status" FROM ${tx.table('rewards_deliveries')} WHERE "idStore"=:store AND "redemptionId"=:id
      `, this.scope({ id }))

      // An external delivery resolves its own redemption; operators only act once it failed.
      if (delivery && delivery.status !== 'FAILED' && delivery.status !== 'CANCELLED' && delivery.status !== 'DELIVERED') throw new Error('REWARDS_DELIVERY_IN_PROGRESS')
      if (delivery?.status === 'FAILED' && outcome === 'CANCELLED') {
        await tx.exec(`UPDATE ${tx.table('rewards_deliveries')} SET "status"='CANCELLED',"updatedAt"=:at WHERE "idStore"=:store AND "redemptionId"=:id`, this.scope({ id, at: new Date().toISOString() }))
      }

      return this.resolveWithin(tx, balance, actorId, id, outcome, reference)
    })
  }

  /** Shared by manual resolution and the delivery worker; runs inside the wallet transaction. */
  async resolveWithin(tx: TransactionPort, balance: number, actorId: string, id: string, outcome: 'FULFILLED' | 'CANCELLED', reference: string): Promise<Redemption> {
    {
      const [current] = await tx.query<Redemption>(`
        SELECT * FROM ${tx.table('rewards_redemptions')} WHERE "idStore"=:store AND "id"=:id
      `, this.scope({ id }))

      if (!current) throw new Error('REWARDS_REDEMPTION_NOT_FOUND')
      if (current.status !== 'PENDING') {
        if (current.status !== outcome || current.resolvedBy !== actorId || current.resolutionReference !== reference) throw new Error('REWARDS_REDEMPTION_RESOLVED')

        return current
      }

      const resolvedAt = new Date().toISOString()

      await tx.exec(`
        UPDATE ${tx.table('rewards_redemptions')} SET "status"=:outcome,"resolvedBy"=:actorId,"resolvedAt"=:resolvedAt,"resolutionReference"=:reference
        WHERE "idStore"=:store AND "id"=:id
      `, this.scope({ id, outcome, actorId, resolvedAt, reference }))
      if (outcome === 'CANCELLED') {
        await this.post(tx, balance, { type: 'REFUND', sourceId: id, delta: current.cost, actorId, reason: reference })
      }

      return { ...current, status: outcome, resolvedBy: actorId, resolvedAt, resolutionReference: reference }
    }
  }
}
