import {
 type QueryInterface,QueryTypes, Transaction
} from 'sequelize'

import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import type { Row, TransactionPort } from '../../../../../../cash_management/domain/repositories/cash.repository'
import { RewardsProgramService } from '../../../../../application/program-service'

/**
 * Publishes the program version that ties the Instagram photos to the first sale, like WhatsApp and
 * invitations. Stores that already earned that medal receive the benefit here, because benefits are
 * otherwise granted only at the moment a medal is earned. Idempotent; earlier versions are kept.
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

    await new RewardsProgramService({ idStore, transaction: async () => { throw new Error('unused') }, bind: () => tx }).installInstagramFeature(tx)
  })
}

/** Program versions and granted rights are history: they are kept on rollback. */
export async function down(): Promise<void> {}
