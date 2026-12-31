import { partitionRegistry, partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import type { QueryInterface } from 'sequelize'

import { splitSaleHistoryByQuarter } from '../../../../persistence/sale-history.quarters'

/**
 * Sale history by quarter (America/Bogota), decided by the owner on 2026-12-08: activates the
 * QUARTER policy and moves the sales already in the single partition to their quarter, in one
 * transaction with count and money checks (sale-history.quarters.ts). Runs after the cutover
 * (20261208100000), so every tenant, existing or new, ends up partitioned by quarter.
 * Idempotent. SQLite only; on Postgres it fails explicitly (path not implemented).
 * Not reversible here: merging quarters back needs the consolidation procedure (ADR-P11).
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  await db.transaction(async transaction => {
    const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db)
    const result = await splitSaleHistoryByQuarter(sql, partitionRegistry, partitionRouter)

    if (result.activated) LogInfo(`[sale-history-quarters] ${schemaName}: trimestral desde ${result.activeFrom}; movidas ${JSON.stringify(result.moved)}`)
  })
}

export async function down (): Promise<void> {
  throw new Error('[sale-history-quarters] no reversible: volver a una sola partición requiere el procedimiento de consolidación (ADR-P11)')
}
