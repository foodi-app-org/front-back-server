import { collectionUniqueSpec } from '@modules/cash_management/infrastructure/db/sequelize/migrations/ddl/20261201150000-sale-payment-one-collection-per-method'
import { activeCancellationUniqueSpec, cancellationGuardsMissing } from '@modules/sales_cancellations/infrastructure/db/sequelize/migrations/ddl/20261204120000-cancellation-operations-integrity'
import { pCodeRefUniqueSpec } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced'
import { SALE_TAX_LINES_SALE_FK, saleTaxLinesFkHealth } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201171000-sale-tax-lines-fk-restrict'
import { LogDanger, LogWarning } from '@shared/utils/logger.utils'
import type { Sequelize } from 'sequelize'

import connect from '../sequelize.connect'
import { ensureUniqueIndex } from './unique-index'

export interface MissingUniqueIndex { index: string, table: string, duplicates: string[] }

/** H9 (lote 5): UNIQUE críticos ausentes o INVALID del tenant, sin escribir (ensureUniqueIndex modo `check`). */
export async function checkUniqueIndexes (db: Sequelize, schema: string): Promise<MissingUniqueIndex[]> {
  const missing: MissingUniqueIndex[] = []

  for (const spec of [pCodeRefUniqueSpec(db, schema), collectionUniqueSpec(db, schema), activeCancellationUniqueSpec(db, schema)]) {
    const outcome = await ensureUniqueIndex(db, spec, 'check')

    if (outcome.status === 'MISSING') missing.push({ index: spec.index, table: spec.table, duplicates: outcome.duplicates })
  }
  // Invariantes de cancelaciones (CHECK/FK en Postgres, triggers en SQLite) ausentes o NOT VALID.
  try {
    for (const guard of await cancellationGuardsMissing(db, schema)) {
      missing.push({ index: guard, table: 'sale_cancellation_operations', duplicates: [] })
    }
  } catch {
    // Tenant sin tablas de cancelación todavía: nada que reportar.
  }
  // N31: FK sale_tax_lines → orders_statuses. Huérfanos siempre; FK ausente en Postgres (en SQLite no se puede crear
  // sin reconstruir la tabla: lo reportan repair y tax:diagnostics).
  const fk = await saleTaxLinesFkHealth(db, schema)

  if (fk.status === 'NOT_VALID_ORPHANS' || (fk.status === 'MISSING' && db.getDialect() === 'postgres')) {
    missing.push({ index: SALE_TAX_LINES_SALE_FK, table: 'sale_tax_lines', duplicates: fk.orphans.map(id => `huérfana ${id}`) })
  }

  return missing
}

/** Tras migrar cada tenant (en cada arranque): LogDanger por cada UNIQUE faltante. Nunca lanza. */
export async function warnMissingUniqueIndexes (schema: string, db: Sequelize = connect()): Promise<MissingUniqueIndex[]> {
  try {
    const missing = await checkUniqueIndexes(db, schema)

    for (const m of missing) {
      LogDanger(`[tenant-migrations] UNIQUE_INDEX_MISSING: ${schema}.${m.table} sin ${m.index} válido` +
        `${m.duplicates.length ? ` (duplicados: ${m.duplicates.join('; ')})` : ''}: riesgo de duplicar ventas/cobros. ` +
        `Deduplicar y ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\``)
    }

    return missing
  } catch (error) {
    LogWarning(`[tenant-migrations] ${schema}: no se pudo verificar los UNIQUE críticos: ${error instanceof Error ? error.message : String(error)}`)

    return []
  }
}
