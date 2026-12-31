import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
 normalizeLevels, projectLevel, type RewardLevel
} from '../domain/levels'
import { readRewardsXpBalance } from './progress'

type VersionRow = { version: number; levelsJson: string; publishedBy: string; publishedAt: string }

export class RewardsLevels {
  constructor(private readonly repository: CashRepository) {}

  private async latest(tx: TransactionPort): Promise<VersionRow | undefined> {
    const [row] = await tx.query<VersionRow>(`
      SELECT "version","levelsJson","publishedBy","publishedAt" FROM ${tx.table('rewards_level_versions')}
      WHERE "idStore"=:store ORDER BY "version" DESC LIMIT 1
    `, { store: this.repository.idStore })

    return row
  }

  async current() {
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => {
      const row = await this.latest(tx)
      const xp = await readRewardsXpBalance(tx, this.repository.idStore)
      const levels = row ? normalizeLevels(JSON.parse(row.levelsJson)) : []

      return { version: row?.version ?? 0, publishedAt: row?.publishedAt ?? null, levels, xp, ...projectLevel(levels, xp) }
    })
  }

  async publish(levels: readonly RewardLevel[], expectedVersion: number, requestKey: string, actor: string): Promise<number> {
    const version = expectedVersion + 1

    if (!Number.isInteger(expectedVersion) || expectedVersion < 0 || version > 2_147_483_647 ||
      typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 100 ||
      typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new Error('REWARDS_INVALID_INPUT')
    const levelsJson = JSON.stringify(normalizeLevels(levels))
    const store = this.repository.idStore

    return this.repository.transaction(async tx => {
      const table = tx.table('rewards_level_versions')
      const [existing] = await tx.query<VersionRow>(`
        SELECT "version","levelsJson","publishedBy","publishedAt" FROM ${table} WHERE "idStore"=:store AND "requestKey"=:requestKey
      `, { store, requestKey })

      if (existing) {
        if (existing.version !== version || existing.levelsJson !== levelsJson || existing.publishedBy !== actor) {
          throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')
        }

        return existing.version
      }
      if (((await this.latest(tx))?.version ?? 0) !== expectedVersion) throw new Error('REWARDS_LEVEL_VERSION_CONFLICT')
      await tx.exec(`
        INSERT INTO ${table} ("idStore","version","requestKey","levelsJson","publishedBy","publishedAt")
        VALUES (:store,:version,:requestKey,:levelsJson,:actor,:publishedAt)
      `, { store, version, requestKey, levelsJson, actor, publishedAt: new Date().toISOString() })

      return version
    })
  }
}
