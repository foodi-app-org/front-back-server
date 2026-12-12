import type { QueryInterface } from 'sequelize'

import { createExpenseTables, dropExpenseTables } from '../../expenses-schema'

/** Gastos (plan de proveedores, fase 1): documento, líneas y pagos. Se omite si el comercio ya las tiene. */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  try {
    await qi.describeTable({ schema, tableName: 'expenses' })
  } catch {
    await createExpenseTables(qi, schema)
  }
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  await dropExpenseTables(qi, schema)
}
