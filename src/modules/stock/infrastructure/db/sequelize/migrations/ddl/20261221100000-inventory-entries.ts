import { createHash } from 'node:crypto'

import type { QueryInterface } from 'sequelize'

import { INVENTORY_ENTRIES, inventoryEntryColumns } from '../../models/sequelize-inventory-entry.model'

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))
const exists = async (qi: QueryInterface, table: { schema: string; tableName: string }): Promise<boolean> => {
  try {
    await qi.describeTable(table)

    return true
  } catch (error) {
    if (missingTable(error)) return false
    throw error
  }
}

/** Entradas de inventario por origen. Aditiva e idempotente: si la tabla existe se omite. */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { schema, tableName: INVENTORY_ENTRIES }

  if (await exists(qi, table)) return
  const ix = `ine_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}`

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(table, inventoryEntryColumns, { transaction })
    await qi.addIndex(table, ['idempotencyKey'], { unique: true, name: `${ix}_idem`, transaction })
    await qi.addIndex(table, ['unitType', 'unitId', 'createdAt'], { name: `${ix}_unit`, transaction })
  })
}

export async function down (): Promise<void> {
  throw new Error('Forward-only financial migration; no deletions')
}
