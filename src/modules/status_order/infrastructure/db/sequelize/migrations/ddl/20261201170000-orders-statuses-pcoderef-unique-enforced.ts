import type { QueryInterface, Sequelize } from 'sequelize'

import { isExpectedDdlConflict } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import {
 ensureUniqueIndex, partialIndexNames, type UniqueIndexSpec
} from '../../../../../../../shared/infrastructure/db/sequelize/migrations/unique-index'
import { LogDanger } from '../../../../../../../shared/utils/logger.utils'
import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

export const PCODEREF_UNIQUE_INDEX = 'uq_orders_statuses_pcoderef'

/**
 * R9.04 (TBL-5/CON-17): UNIQUE de `orders_statuses.pCodeRef` (clave de idempotencia de la venta).
 * `20260201000200` solo avisaba. Esta migración usa `ensureUniqueIndex` (pre-chequeo de duplicados,
 * CONCURRENTLY en Postgres, índice INVALID borrado y recreado).
 *
 * H1 (lote 5): con duplicados NO aborta la corrida del tenant (eso dejaría sin aplicar las migraciones
 * siguientes y el POS caído): registra LogDanger `SALE_DUPLICATE_PCODEREF` con la lista, no crea el índice
 * y queda registrada. `tax:diagnostics` reporta "UNIQUE faltante + duplicados".
 *
 * Runbook: por cada pCodeRef listado, revisar las ventas (stPId, estado, asientos, cobros) con contabilidad;
 * anular o re-referenciar el sobrante con una operación documentada (nunca DELETE de evidencia) y ejecutar
 * `npm run repair:unique-indexes -- --schema <tenant>` (idempotente; falla con la lista si aún hay duplicados).
 */
export const pCodeRefUniqueSpec = (db: Sequelize, schema: string): UniqueIndexSpec => {
  const sqlite = db.getDialect() === 'sqlite'
  const table = sqlite ? `"${schema}.${STATUS_ORDER_MODEL}"` : `"${schema}"."${STATUS_ORDER_MODEL}"`
  const sqliteName = `${schema}.${PCODEREF_UNIQUE_INDEX}`

  return {
    schema,
    table: STATUS_ORDER_MODEL,
    index: PCODEREF_UNIQUE_INDEX,
    sqliteName,
    createSql: `CREATE UNIQUE INDEX "${sqlite ? sqliteName : PCODEREF_UNIQUE_INDEX}" ON ${table} ("pCodeRef")`,
    duplicatesSql: `SELECT "pCodeRef", COUNT(*) AS "n" FROM ${table} WHERE "pCodeRef" IS NOT NULL
      GROUP BY "pCodeRef" HAVING COUNT(*) > 1 ORDER BY "pCodeRef" LIMIT 50`,
    describe: row => `${String(row.pCodeRef)} x${Number(row.n)}`,
    code: 'SALE_DUPLICATE_PCODEREF',
    // El `unique: true` del modelo (o la migración vieja) ya garantiza la clave si es UNIQUE solo sobre pCodeRef.
    alreadyEnforced: async valid => {
      const indexes = await db.getQueryInterface().showIndex({ tableName: STATUS_ORDER_MODEL, schema }) as Array<{ name: string, unique?: boolean, fields?: Array<{ attribute?: string } | string> }>
      const candidates = indexes.filter(ix => ix.unique === true && (sqlite || valid.get(ix.name) === true) &&
        (ix.fields ?? []).map(f => typeof f === 'string' ? f : f.attribute).join(',') === 'pCodeRef')

      if (candidates.length === 0) return false
      // N36: un UNIQUE parcial (WHERE …) no garantiza la clave de idempotencia.
      const partial = await partialIndexNames(db, schema, STATUS_ORDER_MODEL)

      return candidates.some(ix => !partial.has(ix.name))
    }
  }
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  // H6 (lote 5): datos sucios y conflictos esperados no abortan el tenant: el repair la completa.
  try {
    await ensureUniqueIndex(qi.sequelize, pCodeRefUniqueSpec(qi.sequelize, schema), 'migration')
  } catch (error) {
    // N29: solo conflictos esperados (lock/statement timeout, 23505); lo demás se relanza y se reintenta.
    if (!isExpectedDdlConflict(error)) throw error
    LogDanger(`[migration] SALE_PCODEREF_INDEX_PENDING: ${schema}: ${error instanceof Error ? error.message : String(error)}. Ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\``)
  }
}

/** No-op: el UNIQUE de pCodeRef es la garantía de idempotencia de la venta; quitarlo no es un rollback seguro. */
export async function down (): Promise<void> {}
