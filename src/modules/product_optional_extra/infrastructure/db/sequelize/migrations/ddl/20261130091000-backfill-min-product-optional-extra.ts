import { QueryInterface } from 'sequelize'

import { PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL } from '../../models/sequelize-product-optional-extra-sold.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL } from '../../models/sequelize-product-optional-extra.model'


/** Postgres: "schema"."table"; SQLite tenants are tables named "schema.table". */
const tenantTable = (queryInterface: QueryInterface, schemaName: string, tableName: string): string =>
  queryInterface.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${tableName}"` : `"${schemaName}.${tableName}"`

/**
 * Backfill de `numbersOptionalMin` para tenants donde la columna ya existía
 * (creada por sync con default 0) cuando corrió la migración anterior:
 * listas obligatorias (`required = 1`) pasan a mínimo 1. Idempotente.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  for (const tableName of [PRODUCT_OPTIONAL_EXTRA_MODEL, PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL]) {
    try {
      const columns = await queryInterface.describeTable({ tableName, schema: schemaName })
      if (!Object.prototype.hasOwnProperty.call(columns, 'numbersOptionalMin')) continue
    } catch {
      continue
    }
    await queryInterface.sequelize.query(
      `UPDATE ${tenantTable(queryInterface, schemaName, tableName)} SET "numbersOptionalMin" = 1 WHERE "required" = 1 AND "numbersOptionalMin" = 0`
    )
  }
}

export const down = async (): Promise<void> => {
  // Backfill de datos: no se revierte.
}
