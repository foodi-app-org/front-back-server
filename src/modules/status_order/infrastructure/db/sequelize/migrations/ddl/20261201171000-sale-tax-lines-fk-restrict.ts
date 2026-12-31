import {
 type QueryInterface, QueryTypes, type Sequelize
} from 'sequelize'

import { isExpectedDdlConflict, PG_LOCK_TIMEOUT } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { assertSafeSchema } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/unique-index'
import { LogDanger, LogWarning } from '../../../../../../../shared/utils/logger.utils'
import { SALE_TAX_LINE_MODEL } from '../../models/sequelize-sale-tax-line.model'
import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

export const SALE_TAX_LINES_SALE_FK = 'sale_tax_lines_sale_fk'
export { PG_LOCK_TIMEOUT }

export type SaleTaxLinesFkStatus = 'SKIPPED' | 'VALID' | 'NOT_VALID_ORPHANS' | 'MISSING'

/**
 * R9.05 (DAT-13): FK física `sale_tax_lines.saleId → orders_statuses.stPId ON DELETE RESTRICT` (solo Postgres).
 * Borrar una venta con desglose fiscal falla en vez de dejar líneas huérfanas.
 *
 * - `ADD CONSTRAINT … NOT VALID` (no escanea la tabla) y luego `VALIDATE CONSTRAINT` si no hay huérfanos;
 *   cada paso en su transacción con `SET LOCAL lock_timeout = '5s'` (H3). Con huérfanos legacy la FK queda
 *   NOT VALID: igual protege borrados y escrituras nuevas, pero no garantiza las filas existentes.
 *   No borra datos. `tax:diagnostics` (notValidForeignKeys) la reporta mientras siga NOT VALID.
 * - SQLite: agregar una FK exige recrear la tabla (y `PRAGMA foreign_keys` está apagado por defecto), así que
 *   NO se hace: la FK sigue lógica en SQLite.
 *
 * Runbook (H2): re-ejecutar la migración NO la valida (ya quedó registrada). Para cerrarla:
 *  1. Listar huérfanos: `SELECT DISTINCT l."saleId" FROM "<t>"."sale_tax_lines" l LEFT JOIN "<t>"."orders_statuses" o
 *     ON o."stPId" = l."saleId" WHERE o."stPId" IS NULL`.
 *  2. Revisarlos con contabilidad (venta borrada a mano) y corregir con una operación documentada.
 *  3. `npm run repair:unique-indexes -- --schema <t>` (ejecuta `ALTER TABLE … VALIDATE CONSTRAINT "sale_tax_lines_sale_fk"`).
 */
/**
 * N31: estado de la FK sale_tax_lines.saleId → orders_statuses SIN escribir (check de arranque, repair en SQLite,
 * diagnostics). VALID; MISSING (no existe / NOT VALID sin huérfanos); NOT_VALID_ORPHANS (con la lista); SKIPPED sin tablas.
 */
export async function saleTaxLinesFkHealth (db: Sequelize, schema: string): Promise<{ status: SaleTaxLinesFkStatus, orphans: string[] }> {
  if (schema === 'public') return { status: 'SKIPPED', orphans: [] }
  assertSafeSchema(schema)
  const postgres = db.getDialect() === 'postgres'
  const select = async <T extends object>(sql: string): Promise<T[]> =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements: { schema, lines: `${schema}.${SALE_TAX_LINE_MODEL}`, orders: `${schema}.${STATUS_ORDER_MODEL}` } }) as T[]
  const tables = postgres
    ? await select<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = :schema AND tablename IN ('${SALE_TAX_LINE_MODEL}', '${STATUS_ORDER_MODEL}')`)
    : await select<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'table\' AND name IN (:lines, :orders)')

  if (tables.length < 2) return { status: 'SKIPPED', orphans: [] }
  const valid = postgres
    ? (await select<{ valid: boolean }>(`SELECT c.convalidated AS valid FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = :schema AND c.conname = '${SALE_TAX_LINES_SALE_FK}'`))[0]?.valid === true
    : (await select<{ table: string, from: string }>(`PRAGMA foreign_key_list("${schema}.${SALE_TAX_LINE_MODEL}")`))
        .some(fk => fk.table === `${schema}.${STATUS_ORDER_MODEL}` && fk.from === 'saleId')

  if (valid) return { status: 'VALID', orphans: [] }
  const [lines, orders] = postgres
    ? [`"${schema}"."${SALE_TAX_LINE_MODEL}"`, `"${schema}"."${STATUS_ORDER_MODEL}"`]
    : [`"${schema}.${SALE_TAX_LINE_MODEL}"`, `"${schema}.${STATUS_ORDER_MODEL}"`]
  const orphans = (await select<{ saleId: string }>(`SELECT DISTINCT l."saleId" FROM ${lines} l LEFT JOIN ${orders} o ON o."stPId" = l."saleId"
    WHERE o."stPId" IS NULL ORDER BY l."saleId" LIMIT 50`)).map(o => String(o.saleId))

  return { status: orphans.length > 0 ? 'NOT_VALID_ORPHANS' : 'MISSING', orphans }
}

export async function ensureSaleTaxLinesFk (db: Sequelize, schema: string): Promise<SaleTaxLinesFkStatus> {
  if (schema === 'public') return 'SKIPPED'
  // N31: SQLite no puede añadir la FK sin reconstruir la tabla; se REPORTA (MISSING / huérfanos), nunca SKIPPED mudo.
  if (db.getDialect() !== 'postgres') return (await saleTaxLinesFkHealth(db, schema)).status
  const select = async <T extends object>(sql: string): Promise<T[]> =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements: { schema } }) as T[]
  const tables = await select<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = :schema AND tablename IN ('${SALE_TAX_LINE_MODEL}', '${STATUS_ORDER_MODEL}')`)

  if (tables.length < 2) return 'SKIPPED'
  const constraint = await select<{ valid: boolean }>(
    `SELECT c.convalidated AS valid FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = :schema AND c.conname = '${SALE_TAX_LINES_SALE_FK}'`)

  if (constraint[0]?.valid === true) return 'VALID'
  const lines = `"${schema}"."${SALE_TAX_LINE_MODEL}"`
  const alter = async (sql: string): Promise<void> => {
    await db.transaction(async transaction => {
      await db.query(PG_LOCK_TIMEOUT, { transaction })
      await db.query(sql, { transaction })
    })
  }

  if (constraint.length === 0) {
    await alter(`ALTER TABLE ${lines} ADD CONSTRAINT "${SALE_TAX_LINES_SALE_FK}" FOREIGN KEY ("saleId") ` +
      `REFERENCES "${schema}"."${STATUS_ORDER_MODEL}" ("stPId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID`)
  }
  const orphans = await select<{ saleId: string }>(
    `SELECT DISTINCT l."saleId" FROM ${lines} l LEFT JOIN "${schema}"."${STATUS_ORDER_MODEL}" o ON o."stPId" = l."saleId"
     WHERE o."stPId" IS NULL ORDER BY l."saleId" LIMIT 50`)

  if (orphans.length > 0) {
    LogWarning(`[migration] ${SALE_TAX_LINES_SALE_FK} queda NOT VALID en ${schema} (protege borrados y filas nuevas, no las existentes): ` +
      `sale_tax_lines huérfanas de ventas ${orphans.map(o => o.saleId).join(', ')}. Corregirlas y ejecutar ` +
      `\`npm run repair:unique-indexes -- --schema ${schema}\` para validarla (re-ejecutar la migración no lo hace).`)

    return 'NOT_VALID_ORPHANS'
  }
  await alter(`ALTER TABLE ${lines} VALIDATE CONSTRAINT "${SALE_TAX_LINES_SALE_FK}"`)

  return 'VALID'
}

/**
 * H6/N29 (lote 5): ADD CONSTRAINT bloquea orders_statuses: si vence lock_timeout (55P03/57014) o la validación
 * choca con huérfanos en carrera (23503), registra LogDanger y termina OK (queda registrada); la FK la completa
 * el repair. Cualquier otro error se relanza (umzug no la registra y se reintenta).
 */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  try {
    await ensureSaleTaxLinesFk(qi.sequelize, schema)
  } catch (error) {
    if (!isExpectedDdlConflict(error, ['23503'])) throw error
    LogDanger(`[migration] ${SALE_TAX_LINES_SALE_FK} pendiente en ${schema}: ${error instanceof Error ? error.message : String(error)}. ` +
      `Ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\``)
  }
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'postgres') return
  await qi.sequelize.query(`ALTER TABLE "${schema}"."${SALE_TAX_LINE_MODEL}" DROP CONSTRAINT IF EXISTS "${SALE_TAX_LINES_SALE_FK}"`)
}
