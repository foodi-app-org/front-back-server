import { partitionLifecycle } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo, LogWarning } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import type { QueryInterface } from 'sequelize'

import { moveSaleCostLinesToPartitions } from '../../../../persistence/sale-cost-line.migration'
import { installSaleCostRollup } from '../../../../persistence/sale-cost-rollup'

/**
 * Frozen sale cost into the sale-history partitions (template v4, roadmap de rentabilidad, Parte A), one
 * transaction per tenant:
 *  1. existing partitions get the v4 template (and the new `sale_cost_line` table);
 *  2. `sale_cost_lines` rows move to the partition of their sale, with counts and sums checked before
 *     the old table is dropped (sale-cost-line.migration.ts);
 *  3. the cost rollup tables are created; the insert triggers marked every slot dirty, so the
 *     maintenance worker rebuilds the rollup in batches while reads stay exact.
 * Runs after the quarter split (20261208120000). Idempotent. SQLite only: other engines keep the single table.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() !== 'sqlite') return
  await db.transaction(async transaction => {
    const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db)

    await partitionLifecycle.upgradeTemplates(sql)
    await installSaleCostRollup(sql)
    const move = await moveSaleCostLinesToPartitions(sql)

    if (move.moved) LogInfo(`[sale-cost-partitions] ${schemaName}: ${move.moved} filas de costo movidas ${JSON.stringify(move.partitions)}`)
    if (move.unlocated) LogWarning(`[sale-cost-partitions] ${schemaName}: ${move.unlocated} filas de costo sin venta en sale_index quedaron en la partición de su fecha`)
  })
}

export async function down (): Promise<void> {
  throw new Error('[sale-cost-partitions] no reversible: el costo congelado vive en las particiones de ventas')
}
