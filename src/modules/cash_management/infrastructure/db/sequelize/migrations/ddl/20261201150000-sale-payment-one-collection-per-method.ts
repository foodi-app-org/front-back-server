import type { QueryInterface, Sequelize } from 'sequelize'

import { isExpectedDdlConflict } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { ensureUniqueIndex, type UniqueIndexSpec } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/unique-index'
import { LogDanger } from '../../../../../../../shared/utils/logger.utils'
import { cashDialect } from '../cash-migration-port'
import { cashDDL } from '../cash-schema'

const INDEX = 'sale_payments_one_collection_per_method'

/**
 * R6.08 (PAY-4): UNIQUE parcial — una venta no puede tener dos cobros CONFIRMED con el mismo medio
 * (el pago mixto de PAY-3 usa medios distintos). Aditiva e idempotente; los tenants nuevos la reciben de
 * cashDDL vía ensureCashTables. Si la tabla aún no existe, no hace nada.
 *
 * Usa `ensureUniqueIndex` (pre-chequeo de duplicados, CONCURRENTLY en Postgres, INVALID borrado y recreado).
 * H1 (lote 5): con duplicados legacy NO aborta la corrida del tenant: registra LogDanger
 * `CASH_DUPLICATE_COLLECTIONS` con los pares (saleId, payId), no crea el índice y queda registrada.
 * `cashSchemaStatus.missingIndexes` y `tax:diagnostics` (duplicateCollections) lo reportan. `ready=false`
 * no bloquea cobros: ningún cliente (pkg-hook useCashSchemaStatus sin consumidores, back sin guard) lo usa
 * como condición de cobro; es solo diagnóstico.
 *
 * Runbook ante `CASH_DUPLICATE_COLLECTIONS`:
 *  1. Por cada (saleId, payId) listado, revisar los sale_payments y su asiento (journal_entries
 *     sourceType SALE_PAYMENT) con contabilidad; decidir cuál cobro es el real.
 *  2. Corregir el sobrante con una operación documentada (nunca DELETE de evidencia sin acta),
 *     por ejemplo marcarlo CANCELLED con su reversión contable.
 *  3. `npm run repair:unique-indexes -- --schema <tenant>` (idempotente).
 */
export const collectionUniqueSpec = (db: Sequelize, schema: string): UniqueIndexSpec => {
  const d = cashDialect(db)
  const sql = cashDDL(d, schema).find(s => s.includes(INDEX))

  if (!sql) throw new Error(`CASH_SCHEMA_INDEX_MISSING: ${INDEX}`)
  const table = d === 'sqlite' ? `"${schema}.sale_payments"` : `"${schema}"."sale_payments"`

  return {
    schema,
    table: 'sale_payments',
    index: INDEX,
    sqliteName: `${schema}.${INDEX}`,
    createSql: sql,
    duplicatesSql: `SELECT "saleId","payId",COUNT(*) AS "n" FROM ${table} WHERE "direction"='COLLECTION' AND "status"='CONFIRMED'
     GROUP BY "saleId","payId" HAVING COUNT(*) > 1 ORDER BY "saleId","payId" LIMIT 50`,
    describe: row => `(${String(row.saleId)}, ${String(row.payId)}) x${Number(row.n)}`,
    code: 'CASH_DUPLICATE_COLLECTIONS'
  }
}

export async function up (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  // H6 (lote 5): datos sucios y conflictos esperados no abortan el tenant: el repair la completa.
  try {
    await ensureUniqueIndex(q.sequelize, collectionUniqueSpec(q.sequelize, schema), 'migration')
  } catch (error) {
    // N29: solo conflictos esperados (lock/statement timeout, 23505); lo demás se relanza y se reintenta.
    if (!isExpectedDdlConflict(error)) throw error
    LogDanger(`[migration] CASH_COLLECTION_INDEX_PENDING: ${schema}: ${error instanceof Error ? error.message : String(error)}. Ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\``)
  }
}

export async function down (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const d = cashDialect(q.sequelize)

  await q.sequelize.query(`DROP INDEX IF EXISTS ${d === 'sqlite' ? `"${schema}.${INDEX}"` : `"${schema}"."${INDEX}"`}`)
}
