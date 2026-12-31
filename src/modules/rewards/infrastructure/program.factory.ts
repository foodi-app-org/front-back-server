import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import type { SaleFacts } from '../../sales/domain/sale-settlement'
import { SequelizeSalesFactsRepository } from '../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { type Confirmation,RewardsProgramService } from '../application/program-service'
import { isCentralRewardsAvailable } from './central-wallet.factory'
import { LifetimeMetricsReader, type LifetimeSalesSource } from './lifetime-metrics.reader'
import { createRewardsRepository } from './sqlite-repository'
import { SyncedSalesFactsRepository } from './sync/synced-sales-facts'

export function createRewardsProgramService(storeId: string): RewardsProgramService {
  return new RewardsProgramService(createRewardsRepository(storeId))
}

/**
 * Local installations evaluate their own settled facts (provisional, confirmation LOCAL).
 * The central authority evaluates the facts received from linked installations; for "at least"
 * milestones partial evidence can confirm an achievement but never deny it (confirmation CENTRAL).
 */
class LifetimeSalesFacts implements LifetimeSalesSource {
  private readonly local: SequelizeSalesFactsRepository

  private readonly synced: SyncedSalesFactsRepository

  linked = false

  constructor(private readonly storeId: string, repository: CashRepository, private readonly central: boolean) {
    this.local = new SequelizeSalesFactsRepository(storeId, repository)
    this.synced = new SyncedSalesFactsRepository(storeId)
  }

  async resolve(tx: TransactionPort): Promise<void> {
    if (!this.central) return
    const [row] = await tx.query<{ linked: number }>(`SELECT COUNT(*) AS "linked" FROM ${tx.table('rewards_sync_installations')} WHERE "idStore"=:store`, { store: this.storeId })

    this.linked = Number(row?.linked ?? 0) > 0
  }

  async firstSaleAt(tx: TransactionPort): Promise<string | null> {
    const [row] = this.linked
      ? await tx.query<{ first: string | null }>(`SELECT MIN("saleCreatedAt") AS "first" FROM ${tx.table('rewards_synced_sales')} WHERE "idStore"=:store`, { store: this.storeId })
      : await tx.query<{ first: string | null }>(`SELECT CASE WHEN MIN("createdAtMs") IS NULL THEN NULL ELSE strftime('%Y-%m-%d %H:%M:%f +00:00', MIN("createdAtMs") / 1000.0, 'unixepoch') END AS "first" FROM ${tx.table('sale_index')}`)

    return row?.first ?? null
  }

  async version(tx: TransactionPort): Promise<string> {
    const [row] = this.linked
      ? await tx.query<{ v: string }>(`SELECT COUNT(*) || ':' || COALESCE(MAX("receivedAt"),'') AS "v" FROM ${tx.table('rewards_synced_sales')} WHERE "idStore"=:store`, { store: this.storeId })
      : await tx.query<{ v: string }>(`SELECT COUNT(*) || ':' || COALESCE(MAX("updatedAtMs"),'') AS "v" FROM ${tx.table('sale_index')}`)

    return `${this.linked ? 'synced' : 'local'}:${row?.v ?? ''}`
  }

  cohort(range: { startAt: string; endAt: string }, tx: TransactionPort): Promise<SaleFacts[]> {
    return this.linked ? this.synced.cohortUnchecked(range, tx) : this.local.cohort(range, tx)
  }
}

export class RewardsAchievementsRunner {
  constructor(
    private readonly repository: CashRepository,
    private readonly service: RewardsProgramService,
    private readonly sales: LifetimeSalesFacts,
    private readonly reader: LifetimeMetricsReader,
    private readonly clock: () => Date = () => new Date()
  ) {}

  private read<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  async run(force = false) {
    const now = this.clock()
    const plan = await this.read(async tx => {
      await this.sales.resolve(tx)
      const fingerprint = await this.reader.fingerprint(tx, now)
      const [profile] = await tx.query<{ factsFingerprint: string | null }>(`SELECT "factsFingerprint" FROM ${tx.table('rewards_profiles')} WHERE "idStore"=:store`, { store: this.repository.idStore })

      if (!force && profile && profile.factsFingerprint === fingerprint) return null

      return this.reader.read(tx, now)
    })

    if (!plan) return null
    const confirmation: Confirmation = this.sales.linked ? 'CENTRAL' : 'LOCAL'

    return this.service.evaluate(plan.readings, { fingerprint: plan.fingerprint, confirmation })
  }
}

export function createRewardsAchievementsRunner(storeId: string, repository: CashRepository = createRewardsRepository(storeId), central: boolean = isCentralRewardsAvailable()): RewardsAchievementsRunner {
  const sales = new LifetimeSalesFacts(storeId, repository, central)

  return new RewardsAchievementsRunner(repository, new RewardsProgramService(repository), sales, new LifetimeMetricsReader(storeId, sales))
}
