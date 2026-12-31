import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import type { SaleFacts } from '../../../sales/domain/sale-settlement'
import { SequelizeSalesFactsRepository } from '../../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import type { RewardsProgressFacts } from '../../application/progress'
import { payloadFacts, type SalePayload } from '../../domain/sync-events'
import { isCentralRewardsAvailable } from '../central-wallet.factory'

type Range = { startAt: string; endAt: string }

/**
 * Sale facts received from installations. A period is evaluated only with evidence that every
 * active installation captured it completely: its coverage starts at or before the period and its
 * acknowledged watermark reaches the period end. Otherwise the reconciliation fails and retries later.
 */
export class SyncedSalesFactsRepository implements RewardsProgressFacts {
  constructor(private readonly storeId: string) {}

  async cohort(range: Range, tx: TransactionPort): Promise<SaleFacts[]> {
    const installations = await tx.query<{ coverageFrom: string | null; watermark: string | null }>(`
      SELECT "coverageFrom","watermark" FROM ${tx.table('rewards_sync_installations')}
      WHERE "idStore"=:store AND "status"='ACTIVE'`, { store: this.storeId })

    if (!installations.length) throw new Error('REWARDS_SYNC_NO_INSTALLATION')
    const complete = installations.every(i => i.coverageFrom && i.watermark && i.coverageFrom <= range.startAt && i.watermark >= range.endAt)

    if (!complete) throw new Error('REWARDS_SYNC_INCOMPLETE')

    return this.cohortUnchecked(range, tx)
  }

  /** Facts received so far, without the completeness check: positive evidence only. */
  async cohortUnchecked(range: Range, tx: TransactionPort): Promise<SaleFacts[]> {
    const rows = await tx.query<{ factsJson: string }>(`SELECT "factsJson" FROM ${tx.table('rewards_synced_sales')}
      WHERE "idStore"=:store AND "saleCreatedAt" >= :startAt AND "saleCreatedAt" < :endAt ORDER BY "saleCreatedAt","saleId"`,
    { store: this.storeId, ...range })

    return rows.map(r => payloadFacts(JSON.parse(r.factsJson) as SalePayload))
  }
}

/**
 * Chooses the evaluation source per store inside the reconciliation transaction. On the central
 * authority a store linked to at least one installation (active or revoked) is evaluated with the
 * synchronized facts; any other store keeps its own sales tables.
 */
export class RewardsFactsSource implements RewardsProgressFacts {
  private readonly local: SequelizeSalesFactsRepository

  private readonly synced: SyncedSalesFactsRepository

  constructor(private readonly storeId: string, repository: CashRepository, private readonly central: boolean = isCentralRewardsAvailable()) {
    this.local = new SequelizeSalesFactsRepository(storeId, repository)
    this.synced = new SyncedSalesFactsRepository(storeId)
  }

  async cohort(range: Range, tx: TransactionPort): Promise<SaleFacts[]> {
    if (!this.central) return this.local.cohort(range, tx)
    const [row] = await tx.query<{ linked: number }>(`SELECT COUNT(*) AS "linked" FROM ${tx.table('rewards_sync_installations')}
      WHERE "idStore"=:store`, { store: this.storeId })

    return Number(row?.linked ?? 0) > 0 ? this.synced.cohort(range, tx) : this.local.cohort(range, tx)
  }
}
