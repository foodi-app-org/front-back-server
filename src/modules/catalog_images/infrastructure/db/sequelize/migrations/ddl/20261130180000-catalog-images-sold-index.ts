import { QueryInterface } from 'sequelize'

import { PRODUCT_MODEL_SOLD } from '../../../../../../products/infrastructure/db/sequelize/models/sequelize-product-sold.model'

/** Unique per schema (Postgres index names are global within a schema; SQLite tenants share one file). */
const soldImageIndexName = (schemaName: string): string =>
  `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_product_models_sold_proimage_idx`

const tableExists = async (queryInterface: QueryInterface, schemaName: string, tableName: string): Promise<boolean> => {
  try {
    await queryInterface.describeTable({ tableName, schema: schemaName })
    return true
  } catch {
    return false
  }
}

/**
 * Index on sold products' image: the gallery checks whether an order still
 * uses a file before deleting it (CatalogImageRepository.isFileReferencedElsewhere).
 * Idempotent: skips tenants without the table or that already have the index.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  if (!(await tableExists(queryInterface, schemaName, PRODUCT_MODEL_SOLD))) return
  const table = { tableName: PRODUCT_MODEL_SOLD, schema: schemaName }
  const name = soldImageIndexName(schemaName)

  const indexes = (await queryInterface.showIndex(table)) as unknown as Array<{ name: string }>
  if (indexes.some(index => index.name === name)) return

  await queryInterface.addIndex(table, ['ProImage'], { name })
}

export const down = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  try {
    await queryInterface.removeIndex({ tableName: PRODUCT_MODEL_SOLD, schema: schemaName }, soldImageIndexName(schemaName))
  } catch {
    // Index (or table) missing: nothing to revert.
  }
}
