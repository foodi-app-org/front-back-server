import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import {
 expenseColumns, expenseLineColumns, expensePaymentColumns
} from './models/sequelize-expense.models'

const tableOf = (schema: string, tableName: string) => ({ tableName, schema })

/** DDL de gastos por tenant. Idempotente: la usan la migración (comercios nuevos) y `ensureExpenseTables` (comercios existentes). */
export async function createExpenseTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const ix = 'exp_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    const expenses = tableOf(schemaName, 'expenses')

    await qi.createTable(expenses, expenseColumns, { transaction })
    await qi.addIndex(expenses, ['idStore', 'number'], { unique: true, name: `${ix}_number`, transaction })
    await qi.addIndex(expenses, ['idempotencyKey'], { unique: true, name: `${ix}_idem`, transaction })
    // docKey nulo (gasto sin proveedor o sin documento) no choca: solo se evita registrar dos veces el mismo documento.
    await qi.addIndex(expenses, ['idStore', 'docKey'], { unique: true, name: `${ix}_doc`, transaction })
    await qi.addIndex(expenses, ['idStore', 'accountingDate'], { name: `${ix}_acct`, transaction })
    await qi.addIndex(expenses, ['thirdPartyId', 'status'], { name: `${ix}_party`, transaction })
    const lines = tableOf(schemaName, 'expense_lines')

    await qi.createTable(lines, expenseLineColumns, { transaction })
    await qi.addIndex(lines, ['expenseId', 'lineNo'], { unique: true, name: `${ix}_line`, transaction })
    const payments = tableOf(schemaName, 'expense_payments')

    await qi.createTable(payments, expensePaymentColumns, { transaction })
    await qi.addIndex(payments, ['idStore', 'number'], { unique: true, name: `${ix}_pnumber`, transaction })
    await qi.addIndex(payments, ['idempotencyKey'], { unique: true, name: `${ix}_pidem`, transaction })
    await qi.addIndex(payments, ['expenseId'], { name: `${ix}_pexp`, transaction })
  })
}

export async function dropExpenseTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const name of ['expense_payments', 'expense_lines', 'expenses']) await qi.dropTable(tableOf(schemaName, name))
}

const ensured = new Set<string>()

/** Primer uso del proceso: crea las tablas en un comercio que aún no las tiene (sin migración suelta). */
export async function ensureExpenseTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (ensured.has(schemaName)) return
  try {
    await qi.describeTable({ schema: schemaName, tableName: 'expenses' })
  } catch {
    await createExpenseTables(qi, schemaName)
  }
  ensured.add(schemaName)
}
