import { type QueryInterface } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import { CATEGORY_PRODUCT_MODEL } from '../../models/sequelize-model'

/**
 * The only category a new store starts with: products saved without one go to it (create-products.usecase).
 * A store that has any category, archived ones included, is left as it is.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const table = { schema: schemaName, tableName: CATEGORY_PRODUCT_MODEL }
  // `raw` is only here so TypeScript accepts the options: Sequelize omits `attributes` and `limit` from their type.
  const firstRow = { attributes: ['carProId'], limit: 1, raw: true }
  const existing: unknown = await queryInterface.rawSelect(table, firstRow, 'carProId')

  if (existing) return
  const now = new Date()

  await queryInterface.bulkInsert(table, [{
    carProId: uuidv4(),
    pName: process.env.DEFAULT_CATEGORY?.trim() || 'General',
    pState: 1,
    idStore: removeTenantPrefix(schemaName),
    createdAt: now,
    updatedAt: now
  }])
}

/** Nothing to undo: by then it may already hold products. */
export const down = async (): Promise<void> => undefined
