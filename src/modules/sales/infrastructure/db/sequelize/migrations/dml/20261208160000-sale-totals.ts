import { type QueryInterface, QueryTypes } from 'sequelize'
import { partitionLifecycle } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import { backfillSaleIndexAmounts } from '../../../../../../status_order/infrastructure/persistence/sale-index-amounts'
import {
 compareSaleTotals, installSaleTotals, installSaleTotalsSchema, rebuildSaleTotals
} from '../../../../persistence/sale-totals'

/**
 * Transactional sale counters (sale-totals.ts, ADR in the vault): in one transaction per tenant,
 *  1. sale_index gets the sale's amounts (integer minor units) and sale_totals is created;
 *  2. the amounts are copied from every partition's headers;
 *  3. the counters are derived from those rows, then the triggers that keep them are created;
 *  4. sale partitions move to template v3 (header amounts → sale_index);
 *  5. the counters are compared with a fresh derivation: any difference aborts the migration.
 * Nothing commits until all of it holds. Idempotent (a rerun rebuilds). The amount columns exist
 * on Postgres too (the writer fills them); its counters are read live with the same rules.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize
  const tenant = removeTenantPrefix(schemaName)

  if (db.getDialect() !== 'sqlite') {
    await db.transaction(async transaction => {
      const sql = sequelizeSqlPort(tenant, transaction, db)

      for (const column of ['grossMinor', 'discountMinor', 'netMinor']) {
        await sql.exec(`ALTER TABLE ${sql.table('sale_index')} ADD COLUMN IF NOT EXISTS "${column}" BIGINT NOT NULL DEFAULT 0`)
      }
      await backfillSaleIndexAmounts(sql, 'postgres')
    })

    return
  }
  await db.transaction(async transaction => {
    const sql = sequelizeSqlPort(tenant, transaction, db)
    const started = Date.now()

    await installSaleTotalsSchema(sql)
    const sales = await backfillSaleIndexAmounts(sql)

    await rebuildSaleTotals(sql)
    await installSaleTotals(sql)
    await partitionLifecycle.upgradeTemplates(sql)
    const differences = await compareSaleTotals(sql)

    if (differences.length) throw new Error(`[sale-totals] ${schemaName}: contadores distintos de las ventas: ${JSON.stringify(differences)}`)
    LogInfo(`[sale-totals] ${schemaName}: ${sales} ventas, contadores verificados en ${Date.now() - started} ms`)
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const rows = await qi.sequelize.query<{ name: string }>(
    'SELECT "name" FROM sqlite_master WHERE "type" = \'trigger\' AND "name" LIKE \'stt\\_%\' ESCAPE \'\\\' AND "tbl_name" IN (:tables)',
    { type: QueryTypes.SELECT, replacements: { tables: [`${schemaName}.sale_index`, `${schemaName}.sale_refunds`] } })

  for (const { name } of rows) await qi.sequelize.query(`DROP TRIGGER IF EXISTS "${name}"`)
  await qi.sequelize.query(`DROP TABLE IF EXISTS "${schemaName}.sale_totals"`)
  // The amount columns and the v3 header trigger stay: harmless without the counters.
}
