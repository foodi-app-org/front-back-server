import type { Sequelize } from 'sequelize'

import {
 assertSafeSchema, ensureUniqueIndex, schemaExists, type UniqueIndexOutcome
} from '../../../../../../shared/infrastructure/db/sequelize/migrations/unique-index'
import { collectionUniqueSpec } from '../../../../../cash_management/infrastructure/db/sequelize/migrations/ddl/20261201150000-sale-payment-one-collection-per-method'
import { activeCancellationUniqueSpec, ensureCancellationGuards } from '../../../../../sales_cancellations/infrastructure/db/sequelize/migrations/ddl/20261204120000-cancellation-operations-integrity'
import { pCodeRefUniqueSpec } from './ddl/20261201170000-orders-statuses-pcoderef-unique-enforced'
import { ensureSaleTaxLinesFk, type SaleTaxLinesFkStatus } from './ddl/20261201171000-sale-tax-lines-fk-restrict'

export interface RepairReport {
  schema: string
  dialect: string
  pCodeRef: UniqueIndexOutcome | { error: string }
  collections: UniqueIndexOutcome | { error: string }
  cancellations: UniqueIndexOutcome | { error: string }
  cancellationGuards: 'ENSURED' | { error: string }
  saleTaxLinesFk: SaleTaxLinesFkStatus | { error: string }
}

/**
 * H1/H2 (lote 5): reparación idempotente tras deduplicar. Crea los UNIQUE que las migraciones dejaron sin
 * crear por datos sucios (misma lógica: pre-chequeo, CONCURRENTLY, INVALID) y valida la FK NOT VALID de
 * sale_tax_lines. Con duplicados todavía presentes reporta el error con la lista (no borra nada).
 */
export async function repairUniqueIndexes (db: Sequelize, schema: string): Promise<RepairReport> {
  assertSafeSchema(schema)
  // H8: un schema inexistente (typo) no puede terminar "OK" con todo NO_TABLE/SKIPPED.
  if (!await schemaExists(db, schema)) throw new Error(`SCHEMA_NOT_FOUND: ${schema}`)
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | { error: string }> => {
    try { return await fn() } catch (error) { return { error: error instanceof Error ? error.message : String(error) } }
  }

  return {
    schema,
    dialect: db.getDialect(),
    pCodeRef: await attempt(async () => await ensureUniqueIndex(db, pCodeRefUniqueSpec(db, schema), 'repair')),
    collections: await attempt(async () => await ensureUniqueIndex(db, collectionUniqueSpec(db, schema), 'repair')),
    cancellations: await attempt(async () => await ensureUniqueIndex(db, activeCancellationUniqueSpec(db, schema), 'repair')),
    cancellationGuards: await attempt(async () => { await ensureCancellationGuards(db, schema)

 return 'ENSURED' as const }),
    saleTaxLinesFk: await attempt(async () => await ensureSaleTaxLinesFk(db, schema))
  }
}

/** H8: error, tabla faltante (NO_TABLE) o FK no validada/omitida en Postgres cuentan como fallo (exit 1). */
export const repairFailed = (report: RepairReport): boolean =>
  [report.pCodeRef, report.collections, report.cancellations, report.cancellationGuards, report.saleTaxLinesFk]
    .some(r => typeof r === 'object' && 'error' in r) ||
  [report.pCodeRef, report.collections, report.cancellations].some(r => typeof r === 'object' && 'status' in r && r.status !== 'CREATED' && r.status !== 'PRESENT') ||
  report.saleTaxLinesFk === 'NOT_VALID_ORPHANS' ||
  (report.dialect === 'postgres' && report.saleTaxLinesFk === 'SKIPPED')
