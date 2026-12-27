import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Adds "Corregir ventas" (/finance/corrections) next to Devoluciones and Cancelaciones: change the payment method, the
 * products or the discount of a paid sale, with the owner's approval. Same permission as refunds.
 * Idempotent: it never duplicates the entry.
 */
const CORRECTIONS = { smName: 'Corregir ventas', view: 'refunds', smPath: 'finance/corrections', smPriority: 5, smIcon: 'IconEdit' }

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = (name: string) => sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const [parent] = await sequelize.query<{ mId: string }>(
    `SELECT "mId" FROM ${table(MODULES_MODEL)} WHERE "mPath" = 'finance' LIMIT 1`, { type: QueryTypes.SELECT })

  if (!parent) return
  const [existing] = await sequelize.query<{ smId: string }>(
    `SELECT "smId" FROM ${table(SUB_MODULES_MODEL)} WHERE "smPath" = :path LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { path: CORRECTIONS.smPath } })

  if (existing) return
  const now = new Date()

  await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, [{
    ...CORRECTIONS, smId: uuidv4(), smState: 1, mId: parent.mId, createdAt: now, updatedAt: now
  }])
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, { smPath: CORRECTIONS.smPath }, {})
}
