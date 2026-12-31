import type { QueryInterface } from 'sequelize'

import { cashDialect, schemaPort } from '../cash-migration-port'
import { movementConceptDDL, table } from '../cash-schema'

/**
 * R7.02/H4: columna aditiva `cash_movements.accountingConcept` (gasto o anticipo del pago a proveedor),
 * para que el asiento del movimiento sea reconstruible y la caja muestre la clasificación.
 * Idempotente: no hace nada si la tabla no existe o la columna ya está (tenants nuevos la reciben de cashDDL).
 */
export async function up (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const db = q.sequelize
  const d = cashDialect(db)

  table(d, schema, 'cash_movements')
  await db.transaction(async tx => {
    const port = schemaPort(db, tx)
    const columns = d === 'sqlite'
      ? await port.query<{ name: string }>('SELECT name FROM pragma_table_info(:physical)', { physical: `${schema}.cash_movements` })
      : await port.query<{ name: string }>('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = :schema AND table_name = \'cash_movements\'', { schema })

    if (columns.length === 0 || columns.some(column => column.name === 'accountingConcept')) return
    await port.exec(movementConceptDDL(d, schema))
  })
}

export async function down (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const d = cashDialect(q.sequelize)

  await q.sequelize.query(`ALTER TABLE ${table(d, schema, 'cash_movements')} DROP COLUMN "accountingConcept"`)
}
