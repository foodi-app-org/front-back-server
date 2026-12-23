import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import { settlementColumns } from '../../models/sequelize-supplier-payment.models'

/**
 * Rastro de la liquidación de pagos a proveedor: partes de un pago mixto, resolución, deuda previa y motivo del anticipo.
 * Aditiva, por comercio, idempotente y sin relleno: los pagos anteriores quedan en null (no se inventa su motivo).
 * Un comercio cuya tabla nace después ya trae las columnas (purchases-schema): aquí solo se completa lo que falte.
 */
const TABLE = 'supplier_payments'
const indexName = (schema: string): string => `pur_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}_sp_settle`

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

const hasIndex = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<boolean> =>
  (await qi.showIndex(table) as Array<{ name: string }>).some(index => index.name === indexName(table.schema))

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: TABLE, schema: schemaName }
  const columns = await describe(qi, table)
  if (!columns) return
  for (const [name, definition] of Object.entries(settlementColumns)) {
    if (!(name in columns)) await qi.addColumn(table, name, definition)
  }
  if (!await hasIndex(qi, table)) await qi.addIndex(table, ['settlementId'], { name: indexName(schemaName) })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: TABLE, schema: schemaName }
  const columns = await describe(qi, table)
  if (!columns) return
  if (await hasIndex(qi, table)) await qi.removeIndex(table, indexName(schemaName))
  for (const name of Object.keys(settlementColumns)) {
    if (name in columns) await qi.removeColumn(table, name)
  }
}
