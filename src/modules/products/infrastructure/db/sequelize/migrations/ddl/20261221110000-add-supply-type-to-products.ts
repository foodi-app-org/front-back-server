import { DataTypes, type QueryInterface } from 'sequelize'

import { PRODUCT_MODEL } from '../../models/sequelize-product.model'

/**
 * `supplyType`: PREPARED (lo prepara el negocio) | PURCHASED (se compra a un proveedor). Nullable y sin backfill:
 * no se adivina el de los productos existentes, se pregunta la primera vez que se les suben existencias.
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

  if (columns && !('supplyType' in columns)) await qi.addColumn(table, 'supplyType', { type: DataTypes.STRING(10), allowNull: true })
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { tableName: PRODUCT_MODEL, schema }
  const columns = await describe(qi, table)

  if (columns && 'supplyType' in columns) await qi.removeColumn(table, 'supplyType')
}
