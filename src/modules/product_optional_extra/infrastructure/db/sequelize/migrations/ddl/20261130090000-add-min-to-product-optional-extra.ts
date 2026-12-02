import { INTEGER, QueryInterface } from 'sequelize'

import { PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL } from '../../models/sequelize-product-optional-extra-sold.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL } from '../../models/sequelize-product-optional-extra.model'

const COLUMN = 'numbersOptionalMin'
const TABLES = [PRODUCT_OPTIONAL_EXTRA_MODEL, PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL]


/** Postgres: "schema"."table"; SQLite tenants are tables named "schema.table". */
const tenantTable = (queryInterface: QueryInterface, schemaName: string, tableName: string): string =>
  queryInterface.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${tableName}"` : `"${schemaName}.${tableName}"`

/**
 * Agrega `numbersOptionalMin` (mínimo de opciones a elegir) a las listas de
 * adicionales y a su copia vendida, en cada schema de tenant.
 *
 * Regla de negocio: `numbersOptionalMin <= elegidas <= numbersOptionalOnly`.
 * Backfill: listas obligatorias (`required = 1`) quedan con mínimo 1 y las
 * opcionales con 0, preservando el comportamiento previo.
 *
 * Idempotente: si la tabla no existe o ya tiene la columna, no hace nada.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  for (const tableName of TABLES) {
    const table = { tableName, schema: schemaName }
    let columns: Record<string, unknown>
    try {
      columns = await queryInterface.describeTable(table)
    } catch {
      // La tabla aún no existe: la crea su migración con la columna incluida.
      continue
    }

    if (!Object.prototype.hasOwnProperty.call(columns, COLUMN)) {
      await queryInterface.addColumn(table, COLUMN, {
        type: INTEGER,
        allowNull: false,
        defaultValue: 0
      })
    }

    // Backfill siempre (la columna pudo crearla un sync con default 0).
    await queryInterface.sequelize.query(
      `UPDATE ${tenantTable(queryInterface, schemaName, tableName)} SET "${COLUMN}" = 1 WHERE "required" = 1 AND "${COLUMN}" = 0`
    )
  }
}

export const down = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  for (const tableName of TABLES) {
    try {
      await queryInterface.removeColumn({ tableName, schema: schemaName }, COLUMN)
    } catch {
      // Columna inexistente: nada que revertir.
    }
  }
}
