import { DataTypes, type QueryInterface } from 'sequelize'

import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

/**
 * H5: impuesto del domicilio PROPIO (gravado con el default efectivo de la tienda, siempre incluido).
 * Aditiva, por tenant, idempotente, nullable y sin backfill (ventas previas: domicilio sin impuesto).
 * - taxDeliveryTotal: porción del domicilio dentro de sale_tax_lines (taxIncludedTotal sigue siendo solo mercancía).
 * - taxDeliveryCode: categoría aplicada, para asentar el impuesto en su familia (IVA/INC).
 */
const COLUMNS = {
  taxDeliveryTotal: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxDeliveryCode: { type: DataTypes.STRING(20), allowNull: true }
} as const

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch (error) {
    if (missingTable(error)) return null
    throw error
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: STATUS_ORDER_MODEL, schema: schemaName }
  const columns = await describe(qi, table)
  if (!columns) return
  for (const [column, definition] of Object.entries(COLUMNS)) {
    if (!(column in columns)) await qi.addColumn(table, column, { ...definition })
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: STATUS_ORDER_MODEL, schema: schemaName }
  const columns = await describe(qi, table)
  if (!columns) return
  for (const column of Object.keys(COLUMNS)) {
    if (column in columns) await qi.removeColumn(table, column)
  }
}
