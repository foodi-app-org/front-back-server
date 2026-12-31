import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Adds "Salón" (operational floor: tables and open tabs) under Ventas, with its
 * own permission view (tables). Idempotent. Timestamps are stamped by the
 * database: a JS Date in bulk operations is stored as an integer by SQLite.
 */
const FLOOR = { smName: 'Salón', view: 'tables', smPath: 'tables', smPriority: 2, smIcon: 'IconStore' }

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = (name: string) => sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const [parent] = await sequelize.query<{ mId: string }>(
    `SELECT "mId" FROM ${table(MODULES_MODEL)} WHERE "mPath" = 'orders' LIMIT 1`, { type: QueryTypes.SELECT })

  if (!parent) return
  const [existing] = await sequelize.query<{ smId: string }>(
    `SELECT "smId" FROM ${table(SUB_MODULES_MODEL)} WHERE "smPath" = :path LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { path: FLOOR.smPath } })

  if (existing) return
  const now = sequelize.literal('CURRENT_TIMESTAMP')

  await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, [{
    ...FLOOR, smId: uuidv4(), smState: 1, mId: parent.mId, createdAt: now, updatedAt: now
  }])
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, { smPath: FLOOR.smPath }, {})
}
