import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo } from '@shared/utils/logger.utils'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import type { QueryInterface } from 'sequelize'

import { compareKardexRollup, installKardexRollup } from '../../../../persistence/kardex-rollup'

/**
 * Kardex rollup (kardex-rollup.ts): table, triggers and totals of the existing movements, compared
 * with the kardex in the same transaction (any difference aborts). SQLite only; idempotent.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() !== 'sqlite') return
  await db.transaction(async transaction => {
    const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), transaction, db)
    const started = Date.now()

    await installKardexRollup(sql)
    const differences = await compareKardexRollup(sql)

    if (differences.length) throw new Error(`[kardex-rollup] ${schemaName}: totales distintos del kardex: ${JSON.stringify(differences)}`)
    LogInfo(`[kardex-rollup] ${schemaName}: verificado en ${Date.now() - started} ms`)
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const prefix = `skr_${`${schemaName}.stock_history`.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

  for (const suffix of ['ins', 'upd', 'del']) await qi.sequelize.query(`DROP TRIGGER IF EXISTS "${prefix}_${suffix}"`)
  await qi.sequelize.query(`DROP TABLE IF EXISTS "${schemaName}.stock_history_rollup"`)
}
