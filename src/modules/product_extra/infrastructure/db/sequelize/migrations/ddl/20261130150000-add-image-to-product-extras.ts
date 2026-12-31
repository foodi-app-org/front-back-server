import { QueryInterface, STRING } from 'sequelize'

import { EXTRA_PRODUCT_MODEL } from '../../models/sequelize-product-extra.model/sequelize-product-extra.model'

const COLUMN = 'extraImage'

/**
 * Agrega `extraImage` (nombre del archivo en PATH_EXTERNAL_OS) a los
 * complementos de cada tenant. Nullable: sin imagen la UI muestra el icono.
 *
 * Idempotente: si la tabla no existe o ya tiene la columna, no hace nada.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  const table = { tableName: EXTRA_PRODUCT_MODEL, schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await queryInterface.describeTable(table)
  } catch {
    // La tabla aún no existe: la crea su migración con la columna incluida.
    return
  }

  if (!Object.prototype.hasOwnProperty.call(columns, COLUMN)) {
    await queryInterface.addColumn(table, COLUMN, { type: STRING, allowNull: true })
  }
}

export const down = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  try {
    await queryInterface.removeColumn({ tableName: EXTRA_PRODUCT_MODEL, schema: schemaName }, COLUMN)
  } catch {
    // Columna inexistente: nada que revertir.
  }
}
