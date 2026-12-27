import { DataTypes, type QueryInterface } from 'sequelize'

import { PRODUCT_MODEL } from '../../models/sequelize-product.model'

/**
 * `measureUnit`: en qué se mide cada unidad del producto (GRAM, KILOGRAM, POUND…). Opcional y sin backfill: null = sin
 * indicar. No cambia cantidades ni existencias.
 * Aditiva e idempotente: tabla inexistente o columna presente → no hace nada.
 */
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))
const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch (error) {
    // Solo «tabla inexistente»: ocultar otro fallo la dejaría aplicada sin la columna.
    if (missingTable(error)) return null
    throw error
  }
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { tableName: PRODUCT_MODEL, schema }
  const columns = await describe(qi, table)

  if (columns && !('measureUnit' in columns)) await qi.addColumn(table, 'measureUnit', { type: DataTypes.STRING(12), allowNull: true })
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { tableName: PRODUCT_MODEL, schema }
  const columns = await describe(qi, table)

  if (columns && 'measureUnit' in columns) await qi.removeColumn(table, 'measureUnit')
}
