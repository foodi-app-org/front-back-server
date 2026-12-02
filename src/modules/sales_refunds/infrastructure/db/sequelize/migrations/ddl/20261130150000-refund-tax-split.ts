import { DataTypes, type QueryInterface } from 'sequelize'

import { MODEL_SALE_REFUNDS, MODEL_SALE_REFUND_ITEMS } from '../../models/sequelize-sale-refunds.model'

/**
 * TAX-2.5: reparto base/impuesto de lo devuelto (reporte fiscal y contabilidad de la devolución).
 * Aditiva, por tenant, idempotente, todo nullable y SIN backfill: las devoluciones existentes y las de
 * ventas sin `taxEngineVersion` quedan en null y siguen la regla contable anterior.
 *
 * - sale_refunds.taxEngineVersion: versión fiscal de la venta devuelta.
 * - sale_refund_items: taxCode/taxRate del snapshot de la línea vendida y amountMinor = taxBaseMinor + taxAmountMinor.
 */
export const REFUND_COLUMNS = {
  taxEngineVersion: { type: DataTypes.INTEGER, allowNull: true }
} as const
export const REFUND_ITEM_COLUMNS = {
  taxCode: { type: DataTypes.STRING(20), allowNull: true },
  taxRate: { type: DataTypes.DECIMAL(7, 4), allowNull: true },
  taxBaseMinor: { type: DataTypes.BIGINT, allowNull: true },
  taxAmountMinor: { type: DataTypes.BIGINT, allowNull: true }
} as const

const TABLES = [[MODEL_SALE_REFUNDS, REFUND_COLUMNS], [MODEL_SALE_REFUND_ITEMS, REFUND_ITEM_COLUMNS]] as const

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
  for (const [tableName, definitions] of TABLES) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)
    if (!columns) continue
    for (const [column, definition] of Object.entries(definitions)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition })
    }
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, definitions] of TABLES) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)
    if (!columns) continue
    for (const column of Object.keys(definitions)) {
      if (column in columns) await qi.removeColumn(table, column)
    }
  }
}
