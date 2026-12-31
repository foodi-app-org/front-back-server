import type { QueryInterface } from 'sequelize'

import { cashDialect, schemaPort } from '../../../../../../cash_management/infrastructure/db/sequelize/migrations/cash-migration-port'
import { repairCashSchema } from '../../../../../../cash_management/infrastructure/db/sequelize/migrations/cash-schema-health'

/**
 * Classifies the seeded payment methods (Efectivo, Transferencia, Visa,
 * Mastercard) for new tenants.
 *
 * Migrations run in glob order (module folder first), so the cash migration
 * that classifies them (`20261115100002-cash-external-links`) executes BEFORE
 * `20251119023536-bulk-insert-payment-method` inserts them. A new store was
 * left with every method as `UNKNOWN` and could not open a cash session.
 *
 * Re-running the idempotent repair here, after the seed, applies the same
 * safe classification: only static seeds still `UNKNOWN`, matched by
 * name + icon + type. Custom methods are never touched.
 */
export async function up (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const db = q.sequelize
  const dialect = cashDialect(db)

  await db.transaction(async tx => { await repairCashSchema(schemaPort(db, tx), dialect, schema) })
}

export async function down (): Promise<void> {
  throw Error('Forward-only financial migration; no deletions')
}
