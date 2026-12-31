import { randomUUID } from 'node:crypto'

import { PRODUCT_MODEL } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { type QueryInterface,QueryTypes } from 'sequelize'

import {
  openingBalanceMovement,
  STOCK_RECONCILIATION_REPLACEMENTS,
  stockReconciliationQuery,
  toStockReconciliationRow
} from '../../../../repositories/stock-reconciliation-sql'
import { STOCK_HISTORY_MODEL } from '../../models/sequelize-stock-history.model'

/** Solo «la tabla no existe» cuenta como ausente; cualquier otro error se relanza. */
const tableExists = async (qi: QueryInterface, schema: string, tableName: string): Promise<boolean> => {
  try {
    await qi.describeTable({ tableName, schema })

    return true
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('No description found')) return false
    throw error
  }
}

/**
 * R7.01 (INV-12): saldo de apertura del kardex. Por cada producto con `stock` ≠ Σ `delta`
 * inserta un movimiento `opening-balance` por la diferencia. Aditiva (no toca `stock` ni borra
 * movimientos) e idempotente (si la diferencia ya es 0 no inserta nada).
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = qi.sequelize
  const postgres = sequelize.getDialect() === 'postgres'
  const table = (name: string) => postgres ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`

  // Tenant sin productos o sin kardex: nada que conciliar. Cualquier otro error aborta la migración.
  if (!(await tableExists(qi, schemaName, PRODUCT_MODEL)) || !(await tableExists(qi, schemaName, STOCK_HISTORY_MODEL))) return
  const rows = await sequelize.query<Record<string, unknown>>(stockReconciliationQuery(table),
    { type: QueryTypes.SELECT, replacements: STOCK_RECONCILIATION_REPLACEMENTS })
  const now = new Date()
  const movements = rows.map(toStockReconciliationRow).flatMap(row => {
    const movement = openingBalanceMovement(row)

    return movement
      ? [{ id: randomUUID(), pId: row.pId, delta: movement.delta, type: movement.type, meta: JSON.stringify(movement.meta), createdAt: now, updatedAt: now }]
      : []
  })

  if (movements.length === 0) return

  await qi.bulkInsert({ tableName: STOCK_HISTORY_MODEL, schema: schemaName }, movements)
  console.warn(`[stock-opening-balance] ${schemaName}: ${movements.length} producto(s) conciliados con saldo de apertura`)
}

export const down = async (): Promise<void> => {
  // El kardex es de solo anexado: los movimientos de apertura quedan como auditoría.
}
