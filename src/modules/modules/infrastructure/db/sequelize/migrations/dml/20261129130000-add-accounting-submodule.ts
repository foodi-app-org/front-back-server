import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Adds "Contabilidad" (finance/accounting) to the navigation, next to the
 * existing finance entries (Gestión de cajas, Reembolsos) under Configuración.
 * Idempotent: it never duplicates the entry.
 */
const ACCOUNTING = { smName: 'Contabilidad', view: 'settings', smPath: 'finance/accounting', smPriority: 6, smIcon: 'IconInvoice' }

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = (name: string) => sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const [parent] = await sequelize.query<{ mId: string }>(
    `SELECT "mId" FROM ${table(MODULES_MODEL)} WHERE "mPath" = 'configuration' LIMIT 1`, { type: QueryTypes.SELECT })

  if (!parent) return
  const [existing] = await sequelize.query<{ smId: string }>(
    `SELECT "smId" FROM ${table(SUB_MODULES_MODEL)} WHERE "smPath" = :path LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { path: ACCOUNTING.smPath } })

  if (existing) return
  const now = new Date()

  await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, [{
    ...ACCOUNTING, smId: uuidv4(), smState: 1, mId: parent.mId, createdAt: now, updatedAt: now
  }])
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, { smPath: ACCOUNTING.smPath }, {})
}
