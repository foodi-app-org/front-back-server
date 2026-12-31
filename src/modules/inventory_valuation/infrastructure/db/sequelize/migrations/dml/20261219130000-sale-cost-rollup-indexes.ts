import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import type { QueryInterface } from 'sequelize'

import { COST_ROLLUP, installSaleCostRollupIndexes } from '../../../../persistence/sale-cost-rollup'

/**
 * Auditoría 2026-12 (rendimiento): índices cubrientes del detalle del resumen de costo por unidad y por categoría,
 * para comercios que ya tienen el resumen (las instalaciones nuevas los crean en `installSaleCostRollup`).
 * Incremental e idempotente; solo SQLite (el resumen no existe en otros motores). No cambia datos.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const db = qi.sequelize

  if (db.getDialect() !== 'sqlite') return
  const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), null, db)
  const [{ n }] = await sql.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name: sql.table(COST_ROLLUP.detail).replace(/^"|"$/g, '') })

  if (Number(n) === 0) return
  await installSaleCostRollupIndexes(sql)
}

/** Reversible sin pérdida: los índices no guardan datos propios. */
export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const sql = sequelizeSqlPort(removeTenantPrefix(schemaName), null, qi.sequelize)

  for (const index of ['sale_cost_rollup_by_unit', 'sale_cost_rollup_by_category']) await sql.exec(`DROP INDEX IF EXISTS ${sql.table(index)}`)
}
