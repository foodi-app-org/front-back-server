import type { QueryInterface } from 'sequelize'

import { cashDialect, schemaPort } from '../cash-migration-port'
import { cashDDL, table } from '../cash-schema'

const TYPE = 'TIP_PAYOUT'

/**
 * Checklist 1.1: `cash_movements.type` admite TIP_PAYOUT (pago de propinas a trabajadores, Dr 2380 / Cr 1105).
 * Los tenants nuevos lo reciben de cashDDL; esta migración actualiza los existentes. Idempotente.
 *
 * - Postgres: reemplaza el CHECK de `type` (nombre leído de pg_constraint) dentro de una transacción.
 * - SQLite: un CHECK no se altera; se reconstruye la tabla en una sola transacción con el DDL vigente
 *   (mismas columnas, FKs, UNIQUE e índice), copiando todas las filas y verificando el conteo antes de
 *   borrar la original. Si algo falla, la transacción revierte y la tabla original queda intacta.
 *   Ninguna otra tabla referencia `cash_movements` (solo su propia FK originalMovementId).
 * No modifica filas: solo amplía el dominio permitido de `type`.
 */
export async function up (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const db = q.sequelize
  const d = cashDialect(db)
  const physical = table(d, schema, 'cash_movements')

  await db.transaction(async tx => {
    const port = schemaPort(db, tx)

    if (d === 'postgres') {
      const checks = await port.query<{ name: string, definition: string }>(
        `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = :schema AND t.relname = 'cash_movements' AND c.contype = 'c'`, { schema })

      if (checks.length === 0) return
      const typeCheck = checks.find(c => c.definition.includes('SALE_CASH') && c.definition.includes('CLOSING_TRANSFER'))

      if (!typeCheck || typeCheck.definition.includes(TYPE)) return
      const allowed = allowedTypes(d, schema)

      await port.exec(`ALTER TABLE ${physical} DROP CONSTRAINT "${typeCheck.name}"`)
      await port.exec(`ALTER TABLE ${physical} ADD CONSTRAINT "${typeCheck.name}" CHECK ("type" IN (${allowed}))`)

      return
    }
    const current = await port.query<{ sql: string }>('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = :name', { name: `${schema}.cash_movements` })

    if (current.length === 0 || current[0].sql.includes(`'${TYPE}'`)) return
    const createSql = cashDDL(d, schema).find(s => s.startsWith(`CREATE TABLE ${physical} `))
    const indexSql = cashDDL(d, schema).filter(s => / ON "[^"]*\.cash_movements"\(/.test(s))

    if (!createSql) throw new Error('CASH_MIGRATION_DDL_MISSING: cash_movements')
    const legacy = table(d, schema, 'cash_movements_pre_tip_payout')
    const columns = (await port.query<{ name: string }>('SELECT name FROM pragma_table_info(:name)', { name: `${schema}.cash_movements` }))
      .map(c => `"${c.name}"`).join(',')
    const [{ n: before }] = await port.query<{ n: number }>(`SELECT count(*) AS n FROM ${physical}`)

    // Renombrar sin reescribir referencias de otras tablas (no hay) ni dejar la FK propia apuntando al nombre temporal.
    await port.exec('PRAGMA legacy_alter_table = ON')
    try {
      await port.exec(`ALTER TABLE ${physical} RENAME TO ${legacy}`)
      for (const idx of indexSql) await port.exec(`DROP INDEX IF EXISTS ${idx.match(/^CREATE (?:UNIQUE )?INDEX ("[^"]+")/)?.[1] ?? '""'}`)
      await port.exec(createSql)
      await port.exec(`INSERT INTO ${physical} (${columns}) SELECT ${columns} FROM ${legacy}`)
      const [{ n: after }] = await port.query<{ n: number }>(`SELECT count(*) AS n FROM ${physical}`)

      if (Number(after) !== Number(before)) throw new Error(`CASH_MIGRATION_ROWCOUNT: ${before} → ${after}`)
      // La FK propia (originalMovementId, ON DELETE RESTRICT) quedó apuntando a la copia: con foreign_keys=ON
      // (no se puede apagar dentro de la transacción) el DROP fallaría. Se vacía la copia de hojas hacia raíces.
      for (let pending = Number(before); pending > 0;) {
        await port.exec(`DELETE FROM ${legacy} WHERE "id" NOT IN (SELECT "originalMovementId" FROM ${legacy} WHERE "originalMovementId" IS NOT NULL)`)
        const [{ n }] = await port.query<{ n: number }>(`SELECT count(*) AS n FROM ${legacy}`)

        if (Number(n) === pending) throw new Error('CASH_MIGRATION_REVERSAL_CYCLE')
        pending = Number(n)
      }
      await port.exec(`DROP TABLE ${legacy}`)
      for (const idx of indexSql) await port.exec(idx)
    } finally {
      await port.exec('PRAGMA legacy_alter_table = OFF')
    }
  })
}

/** Lista de tipos del DDL vigente (fuente única: cashDDL). */
function allowedTypes (d: 'sqlite' | 'postgres', schema: string): string {
  const createSql = cashDDL(d, schema).find(s => s.startsWith(`CREATE TABLE ${table(d, schema, 'cash_movements')} `)) ?? ''
  const match = createSql.match(/"type" VARCHAR\(24\) NOT NULL CHECK\("type" IN \(([^)]*)\)\)/)

  if (!match || !match[1].includes(`'${TYPE}'`)) throw new Error('CASH_MIGRATION_DDL_MISSING: cash_movements.type')

  return match[1]
}

/** Sin reversión automática: quitar TIP_PAYOUT invalidaría movimientos de caja ya registrados con ese tipo. */
export async function down (): Promise<void> {}
