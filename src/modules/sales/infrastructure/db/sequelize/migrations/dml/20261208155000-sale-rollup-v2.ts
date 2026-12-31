import type { QueryInterface } from 'sequelize'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import {
 installSaleRollup, refreshSaleRollup, resetSaleRollup
} from '../../../../persistence/sale-rollup'

/**
 * Sale rollup v2 (revision per dirty slot, running totals, gross/discount/net measures) for the
 * tenants that received v1 from 20261208150000 before it changed. One transaction per tenant;
 * rebuilds every slot from the sale history, so it is exact whatever v1 left. Idempotent.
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

    if (rebuilt) LogInfo(`[sale-rollup-v2] ${schemaName}: ${rebuilt} franjas de 15 min recalculadas`)
  })
}

export async function down (): Promise<void> {
  // v1 is not restored: 20261208150000's down drops the rollup entirely.
}
