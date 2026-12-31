import {
 DataTypes, type QueryInterface, type Transaction
} from 'sequelize'

import { PG_LOCK_TIMEOUT, withLockRetry } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

/**
 * D-12 (RT-06-02): quién aplicó la cortesía o el descuento de la venta. Aditiva, nullable, idempotente y
 * SIN backfill (las ventas anteriores quedan en null). Corre antes de 20261201170000 (UNIQUE que puede
 * fallar) porque el modelo declara la columna; mismo esquema de lock/reintentos que 20261201165000.
 */
const COLUMN = 'discountAppliedBy'
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

async function apply (qi: QueryInterface, schemaName: string, tx: [] | [{ transaction: Transaction }]): Promise<void> {
  const table = { tableName: STATUS_ORDER_MODEL, schema: schemaName }
  let columns: Record<string, unknown>

  try { columns = await qi.describeTable(table) } catch (error) { if (missingTable(error)) return; throw error }
  if (!(COLUMN in columns)) await qi.addColumn(table, COLUMN, { type: DataTypes.STRING(36), allowNull: true }, ...tx)
}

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

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: STATUS_ORDER_MODEL, schema: schemaName }
  const columns = await qi.describeTable(table).catch(() => null)

  if (columns && COLUMN in columns) await qi.removeColumn(table, COLUMN)
}
