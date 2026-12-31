import {
 DataTypes, type QueryInterface, type Transaction
} from 'sequelize'

import { PG_LOCK_TIMEOUT, withLockRetry } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'

/**
 * D-13 (RT-03-04): `product_models_sold.taxSource` = nivel del que salió el código al vender
 * (PRODUCT | CATEGORY | ACTIVITY | STORE | UNCLASSIFIED). Aditiva, nullable, idempotente y SIN backfill:
 * las ventas anteriores quedan en null. `sale_tax_lines` no la lleva: agrega por tarifa y mezcla orígenes.
 * Igual que 20261201165000: transacción con lock_timeout y withLockRetry, y corre ANTES de las migraciones
 * de UNIQUE/FK (166000 < 170000) porque el modelo declara la columna.
 */
const COLUMNS = {
  product_models_sold: { taxSource: { type: DataTypes.STRING(12), allowNull: true } }
} as const
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  if (qi.sequelize.getDialect() === 'postgres') {
    await withLockRetry(async () => {
      await qi.sequelize.transaction(async transaction => {
        await qi.sequelize.query(PG_LOCK_TIMEOUT, { transaction })
        await apply(qi, schemaName, [{ transaction }])
      })
    })

    return
  }
  await apply(qi, schemaName, [])
}

async function apply (qi: QueryInterface, schemaName: string, tx: [] | [{ transaction: Transaction }]): Promise<void> {
  for (const [tableName, definitions] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    let columns: Record<string, unknown>

    try { columns = await qi.describeTable(table) } catch (error) { if (missingTable(error)) continue; throw error }
    for (const [column, definition] of Object.entries(definitions)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition }, ...tx)
    }
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, definitions] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    const columns = await qi.describeTable(table).catch(() => null)

    if (!columns) continue
    for (const column of Object.keys(definitions)) if (column in columns) await qi.removeColumn(table, column)
  }
}
