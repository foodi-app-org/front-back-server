import { randomUUID } from 'crypto'
import { QueryInterface, QueryTypes } from 'sequelize'

import { CATALOG_IMAGE_MODEL, catalogImageColumns } from '../../models/sequelize-catalog-image.model'

/** Postgres: "schema"."table"; SQLite tenants are tables named "schema.table". */
const tenantTable = (queryInterface: QueryInterface, schemaName: string, tableName: string): string =>
  queryInterface.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${tableName}"` : `"${schemaName}.${tableName}"`
const tableExists = async (queryInterface: QueryInterface, schemaName: string, tableName: string): Promise<boolean> => {
  try {
    await queryInterface.describeTable({ tableName, schema: schemaName })

    return true
  } catch {
    return false
  }
}
/** Legacy single-image columns copied into the gallery as each item's cover. */
const LEGACY_SOURCES = [
  { entityType: 'PRODUCT', table: 'product_models', idColumn: 'pId', imageColumn: 'ProImage' },
  { entityType: 'EXTRA', table: 'products_extras', idColumn: 'exPid', imageColumn: 'extraImage' },
  { entityType: 'CATEGORY', table: 'category_products', idColumn: 'carProId', imageColumn: 'ProImage' }
] as const

/**
 * Multi-image galleries for products, complements and categories.
 * Idempotent: creates the table only once and backfills each existing single
 * image (stored file name, not placeholders or URLs) as the item's cover.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  const table = { tableName: CATALOG_IMAGE_MODEL, schema: schemaName }

  if (!(await tableExists(queryInterface, schemaName, CATALOG_IMAGE_MODEL))) {
    await queryInterface.createTable(table, catalogImageColumns)
    await queryInterface.addIndex(table, ['entityType', 'entityId', 'position'], {
      name: `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_catalog_images_entity_idx`
    })
  }

  const target = tenantTable(queryInterface, schemaName, CATALOG_IMAGE_MODEL)
  const storeId = schemaName.replace(/^tenant_/, '')

  for (const source of LEGACY_SOURCES) {
    if (!(await tableExists(queryInterface, schemaName, source.table))) continue
    const columns = await queryInterface.describeTable({ tableName: source.table, schema: schemaName })

    if (!Object.prototype.hasOwnProperty.call(columns, source.imageColumn)) continue

    const rows = await queryInterface.sequelize.query<{ id: string, image: string }>(
      `SELECT "${source.idColumn}" AS id, "${source.imageColumn}" AS image FROM ${tenantTable(queryInterface, schemaName, source.table)}
       WHERE "${source.imageColumn}" IS NOT NULL AND "${source.imageColumn}" <> ''`,
      { type: QueryTypes.SELECT }
    )

    for (const row of rows) {
      const image = String(row.image).trim()

      // Only stored file names: skip placeholders ("/images/…"), URLs and paths.
      if (!image || /[\\/]/.test(image) || image === 'null' || image === 'undefined') continue

      const existing = await queryInterface.sequelize.query<{ total: number | string }>(
        `SELECT COUNT(*) AS total FROM ${target} WHERE "entityType" = :entityType AND "entityId" = :entityId`,
        { type: QueryTypes.SELECT, replacements: { entityType: source.entityType, entityId: row.id } }
      )

      if (Number(existing[0]?.total ?? 0) > 0) continue

      await queryInterface.bulkInsert(table, [{
        imageId: randomUUID(),
        idStore: storeId,
        entityType: source.entityType,
        entityId: row.id,
        fileName: image,
        position: 0,
        isCover: true,
        createdAt: new Date(),
        updatedAt: new Date()
      }])
    }
  }
}

export const down = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  await queryInterface.dropTable({ tableName: CATALOG_IMAGE_MODEL, schema: schemaName })
}
