import type { QueryInterface } from 'sequelize'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import {
 installSaleRollup, refreshSaleRollup, resetSaleRollup
} from '../../../../persistence/sale-rollup'

/**
 * Sale rollup (sale-rollup.ts): totals per 15-minute slot and per category, with sale_index
 * triggers that mark changed slots. Installs the tables and triggers and builds the totals of the
 * existing sales, in one transaction per tenant. Runs after the quarter split (20261208120000).
 * Idempotent: a rerun rebuilds every slot from the sale history. SQLite only (triggers); on
 * Postgres the reads fall back to the live computation.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() !== 'sqlite') return
  await db.transaction(async transaction => {
    const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db)

    await installSaleRollup(sql)
    await resetSaleRollup(sql)
    const rebuilt = await refreshSaleRollup(sql, Number.MAX_SAFE_INTEGER)

    if (rebuilt) LogInfo(`[sale-rollup] ${schemaName}: ${rebuilt} franjas de 15 min calculadas`)
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const sqlite = (name: string): string => `"${schemaName}.${name}"`
  const prefix = `srl_${`${schemaName}.sale_index`.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

  for (const suffix of ['ins', 'upd', 'del']) await qi.sequelize.query(`DROP TRIGGER IF EXISTS "${prefix}_${suffix}"`)
  for (const table of ['sale_rollup_slot', 'sale_rollup_category', 'sale_rollup_dirty', 'sale_rollup_total']) await qi.sequelize.query(`DROP TABLE IF EXISTS ${sqlite(table)}`)
}
