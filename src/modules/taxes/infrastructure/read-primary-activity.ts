import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { QueryTypes } from 'sequelize'

import type { PrimaryEconomicActivity } from '../domain/tax-profile'

/**
 * CIIU principal del perfil legal: una sola consulta (join store_economic_activities.isPrimary →
 * economic_activities). Sin actividad principal → null.
 */
export const readPrimaryActivity = async (storeId: string): Promise<PrimaryEconomicActivity | null> => {
  const db = models.StoreEconomicActivity.sequelize

  if (!db) throw new Error('Database connection not initialized')
  const qi = db.getQueryInterface()
  // quoteTable vive en el queryGenerator (no tipado en la API pública de Sequelize v6).
  const gen = (qi as unknown as { queryGenerator: { quoteTable: (table: unknown) => string } }).queryGenerator
  const links = gen.quoteTable(models.StoreEconomicActivity.schema(MigrationFolder.Public).getTableName())
  const catalog = gen.quoteTable(models.EconomicActivity.schema(MigrationFolder.Public).getTableName())
  const q = (name: string) => qi.quoteIdentifier(name)
  const rows = await db.query<{ code: string, name: string }>(
    `SELECT ea.${q('eaCode')} AS ${q('code')}, ea.${q('eaName')} AS ${q('name')}
       FROM ${links} sea
       JOIN ${catalog} ea ON ea.${q('eaId')} = sea.${q('eaId')}
      WHERE sea.${q('idStore')} = :storeId AND sea.${q('isPrimary')} = :primary
      LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { storeId, primary: true } }
  )
  const row = rows[0]

  return row?.code ? { code: String(row.code), name: String(row.name ?? '') } : null
}
