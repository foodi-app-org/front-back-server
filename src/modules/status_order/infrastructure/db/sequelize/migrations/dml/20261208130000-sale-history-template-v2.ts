import { partitionLifecycle } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import type { QueryInterface } from 'sequelize'

/**
 * Brings every existing sale partition to the current template (sale-history.partitions.ts), in one
 * transaction per tenant. v2 adds the cart-reference index of the sale header. New partitions are
 * created with the current template already. Idempotent: each partition records its version.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() !== 'sqlite') return
  await db.transaction(async transaction => {
    const upgraded = await partitionLifecycle.upgradeTemplates(sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db))

    if (upgraded.length) LogInfo(`[sale-history-template] ${schemaName}: ${upgraded.length} particiones actualizadas`)
  })
}

export async function down (): Promise<void> {
  // Template steps only add indexes; leaving them is harmless.
}
