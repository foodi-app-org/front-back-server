import {
 type QueryInterface,QueryTypes, Transaction
} from 'sequelize'

import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import type { Row, TransactionPort } from '../../../../../../cash_management/domain/repositories/cash.repository'
import { RewardsProgramService } from '../../../../../application/program-service'
import { hasFeatureUsage } from '../../../../lifetime-metrics.reader'

/**
 * Bootstrap of the default Rewards program. Runs for a store being created (its tenant migrations
 * run at registration) and, through the tenant runner, as the backfill of existing stores.
 * Idempotent: program v1 and the profile are inserted once; nothing is deleted or rewritten.
 * Stores with earlier sales, employees or WhatsApp sessions keep both features (grandfathering).
 * Historical milestones are recognized afterwards by the achievement engine from settled facts,
 * each one at most once.
 */
export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const db = qi.sequelize
  const idStore = removeTenantPrefix(schema)

  await db.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    const tx: TransactionPort = {
      table: name => `"${`${schema}.${name}`.replace(/"/g, '""')}"`,
      query: async <T = Row>(sql: string, params: Row = {}) => await db.query(sql, { replacements: params as never, transaction, type: QueryTypes.SELECT }) as T[],
      exec: async (sql: string, params: Row = {}) => { await db.query(sql, { replacements: params as never, transaction }) }
    }
    const service = new RewardsProgramService({ idStore, transaction: async () => { throw new Error('unused') }, bind: () => tx })
    const used = await hasFeatureUsage(tx, idStore)

    await service.bootstrap(tx, used ? 'BACKFILL' : 'NEW_STORE', { hasUsage: async () => used })
  })
}

/** Data is kept on rollback; the DDL migration owns the tables. */
export async function down(): Promise<void> {}
