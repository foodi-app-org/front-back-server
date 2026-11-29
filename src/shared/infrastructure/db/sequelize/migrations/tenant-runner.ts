import { LogInfo, LogWarning } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'

import { listStoreIds } from '../store-ids'
import { createUmzugMigrator } from './umzug.config'

/**
 * Applies pending tenant migrations to EXISTING stores (until now they only
 * ran when a store was created). Idempotent: each tenant tracks what it already
 * applied in its own meta table, so only new migrations run. Stores are
 * processed one by one; a failing store is logged and does not stop the rest.
 * Disable with RUN_TENANT_MIGRATIONS_ON_BOOT=false.
 */
export async function runTenantMigrations (): Promise<void> {
  if (process.env.RUN_TENANT_MIGRATIONS_ON_BOOT === 'false') return
  for (const idStore of await listStoreIds()) {
    try {
      const applied = await (await createUmzugMigrator(getTenantName(idStore) as never)).up()
      if (applied.length) LogInfo(`[tenant-migrations] ${idStore}: ${applied.map(m => m.name).join(', ')}`)
    } catch (error) {
      LogWarning(`[tenant-migrations] ${idStore} failed: ${(error as Error).message}`)
    }
  }
}
