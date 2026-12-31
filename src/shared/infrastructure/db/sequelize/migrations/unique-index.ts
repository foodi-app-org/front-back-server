import { LogDanger } from '@shared/utils/logger.utils'
import { QueryTypes, type Sequelize } from 'sequelize'

import { isExpectedDdlConflict } from './lock-retry'

/** Postgres: validez (pg_index.indisvalid) de los índices de un schema. */
export const PG_INDEX_VALIDITY_SQL = 'SELECT c.relname AS "name", i.indisvalid AS "valid" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = :schema'

/**
 * Schemas de tenant interpolados en SQL entre comillas: letras, dígitos, `_` y `-` (máx. 63, límite de PG).
 * Los tenants reales son `tenant_<uuid>` (getTenantName) y llevan `-`: un /^[a-z0-9_]+$/ los rechazaría.
 * Sin comillas, puntos ni espacios: no se puede salir del identificador.
 */
export const SAFE_SCHEMA = /^[a-zA-Z0-9_-]{1,63}$/
export const assertSafeSchema = (schema: string): string => {
  if (!SAFE_SCHEMA.test(schema)) throw new Error(`SCHEMA_INVALID: ${JSON.stringify(schema)} (solo [a-zA-Z0-9_-], máx. 63)`)

  return schema
}

export interface UniqueIndexSpec {
  schema: string
  /** Tabla lógica (sin schema). */
  table: string
  /** Nombre del índice en Postgres (en SQLite se usa `sqliteName`). */
  index: string
  sqliteName: string
  /** `CREATE UNIQUE INDEX <nombre> ON <tabla> (...)` sin IF NOT EXISTS ni CONCURRENTLY. */
  createSql: string
  /** SELECT de duplicados (máx. 50 filas) que impiden el índice. */
  duplicatesSql: string
  describe: (row: Record<string, unknown>) => string
  /** Código del error/aviso: SALE_DUPLICATE_PCODEREF, CASH_DUPLICATE_COLLECTIONS… */
  code: string
  /** Otra garantía equivalente ya presente (p. ej. el `unique: true` del modelo). */
  alreadyEnforced?: (valid: ReadonlyMap<string, boolean>) => Promise<boolean>
}

export type UniqueIndexOutcome =
  | { status: 'NO_TABLE' | 'PRESENT' | 'CREATED', duplicates: [] }
  | { status: 'MISSING' | 'SKIPPED_DUPLICATES' | 'SKIPPED_INVALID' | 'SKIPPED_ERROR', duplicates: string[] }

export type UniqueIndexMode = 'migration' | 'repair' | 'check'

/** H7: tiempos máximos del CREATE/DROP INDEX CONCURRENTLY (no puede ir en transacción: sesión fijada). */
export const PG_INDEX_SESSION_TIMEOUTS = ['SET lock_timeout = \'5s\'', 'SET statement_timeout = \'60s\'']
const PG_INDEX_SESSION_RESET = ['RESET lock_timeout', 'RESET statement_timeout']

interface PinnedConnection { query: (sql: string) => Promise<unknown> }
interface ConnectionManagerLike {
  getConnection: (options: { type: 'write' }) => Promise<unknown>
  releaseConnection: (connection: unknown) => unknown
}

/**
 * Ejecuta `sql` en UNA conexión con `lock_timeout`/`statement_timeout` de sesión (y los restablece): un
 * `SET` vía `db.query` podría caer en otra conexión del pool, y CONCURRENTLY no admite transacción.
 */
async function runWithSessionTimeouts (db: Sequelize, sql: string): Promise<void> {
  const manager = (db as unknown as { connectionManager: ConnectionManagerLike }).connectionManager
  const connection = await manager.getConnection({ type: 'write' }) as PinnedConnection

  try {
    for (const statement of PG_INDEX_SESSION_TIMEOUTS) await connection.query(statement)
    await connection.query(sql)
  } finally {
    try { for (const statement of PG_INDEX_SESSION_RESET) await connection.query(statement) } finally { await manager.releaseConnection(connection) }
  }
}

/**
 * N36: nombres de los índices PARCIALES (con WHERE) de una tabla. Un UNIQUE parcial no garantiza la clave
 * fuera de su predicado: `alreadyEnforced` no debe contarlo (SQLite: PRAGMA index_list.partial; PG: indpred).
 */
export async function partialIndexNames (db: Sequelize, schema: string, table: string): Promise<Set<string>> {
  assertSafeSchema(schema)
  const rows = db.getDialect() === 'postgres'
    ? await db.query('SELECT c.relname AS "name" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = :schema AND t.relname = :table AND i.indpred IS NOT NULL', { type: QueryTypes.SELECT, replacements: { schema, table } }) as Array<{ name: string }>
    : (await db.query(`PRAGMA index_list("${schema}.${table.replace(/"/g, '')}")`, { type: QueryTypes.SELECT }) as Array<{ name: string, partial: number }>).filter(r => Number(r.partial) === 1)

  return new Set(rows.map(r => String(r.name)))
}

/** true si el schema existe (Postgres: pg_namespace; SQLite: alguna tabla `<schema>.*`). */
export async function schemaExists (db: Sequelize, schema: string): Promise<boolean> {
  assertSafeSchema(schema)
  const rows = db.getDialect() === 'postgres'
    ? await db.query('SELECT nspname FROM pg_namespace WHERE nspname = :schema', { type: QueryTypes.SELECT, replacements: { schema } })
    : await db.query('SELECT name FROM sqlite_master WHERE type = \'table\' AND substr(name, 1, :len) = :prefix', { type: QueryTypes.SELECT, replacements: { len: schema.length + 1, prefix: `${schema}.` } })

  return rows.length > 0
}

/**
 * Crea un índice UNIQUE de forma idempotente y segura (R9.04 / R6.08, H1/H7 lote 5):
 * - Postgres: un índice INVALID previo se borra (DROP INDEX CONCURRENTLY) y se crea con CONCURRENTLY
 *   (no bloquea escrituras), con lock_timeout 5 s y statement_timeout 60 s en una conexión fijada. Si el
 *   CREATE falla (duplicado en carrera, lock/statement timeout) o queda INVALID, se borra y se reporta.
 * - Con duplicados NO crea el índice.
 * Modo `migration`: con datos sucios o timeout registra LogDanger y TERMINA OK (la migración queda registrada y
 * el tenant sigue aplicando las siguientes). Reparación: `npm run repair:unique-indexes -- --schema X`.
 * Modo `repair`: con datos sucios o timeout lanza `<code>` con la lista.
 * Modo `check` (H9): no escribe; devuelve PRESENT, NO_TABLE o MISSING (con los duplicados actuales).
 */
export async function ensureUniqueIndex (db: Sequelize, spec: UniqueIndexSpec, mode: UniqueIndexMode): Promise<UniqueIndexOutcome> {
  const { schema } = spec

  if (schema === 'public') return { status: 'NO_TABLE', duplicates: [] }
  assertSafeSchema(schema)
  const d = db.getDialect()

  if (d !== 'postgres' && d !== 'sqlite') throw new Error(`UNSUPPORTED_DIALECT: ${d}`)
  const select = async <T extends object>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements }) as T[]
  const exists = d === 'sqlite'
    ? await select('SELECT name FROM sqlite_master WHERE type = \'table\' AND name = :name', { name: `${schema}.${spec.table}` })
    : await select('SELECT tablename AS name FROM pg_tables WHERE schemaname = :schema AND tablename = :table', { schema, table: spec.table })

  if (exists.length === 0) return { status: 'NO_TABLE', duplicates: [] }

  const validity = async (): Promise<Map<string, boolean>> => d === 'postgres'
    ? new Map((await select<{ name: string, valid: boolean }>(PG_INDEX_VALIDITY_SQL, { schema })).map(r => [r.name, r.valid]))
    : new Map((await select<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'index\' AND name = :name', { name: spec.sqliteName })).map(r => [r.name, true]))
  const exec = async (sql: string): Promise<void> => { d === 'postgres' ? await runWithSessionTimeouts(db, sql) : await db.query(sql) }
  const dropInvalid = async (): Promise<void> => { await exec(`DROP INDEX CONCURRENTLY IF EXISTS "${schema}"."${spec.index}"`) }
  const duplicatesNow = async (): Promise<string[]> => (await select<Record<string, unknown>>(spec.duplicatesSql)).map(spec.describe)
  const initial = await validity()
  const present = async (valid: ReadonlyMap<string, boolean>): Promise<boolean> =>
    valid.get(d === 'postgres' ? spec.index : spec.sqliteName) === true || (await spec.alreadyEnforced?.(valid) ?? false)

  if (mode === 'check') return await present(initial) ? { status: 'PRESENT', duplicates: [] } : { status: 'MISSING', duplicates: await duplicatesNow() }

  if (d === 'postgres' && initial.get(spec.index) === false) await dropInvalid()
  if (await present(await validity())) return { status: 'PRESENT', duplicates: [] }

  const dirty = async (status: 'SKIPPED_DUPLICATES' | 'SKIPPED_INVALID' | 'SKIPPED_ERROR', duplicates: string[]): Promise<UniqueIndexOutcome> => {
    const message = `${spec.code}: ${schema}.${spec.table} tiene ${duplicates.length} duplicado(s); índice ${spec.index} NO creado. ` +
      `Deduplicar y ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\`: ${duplicates.join('; ')}`

    if (mode === 'repair') throw new Error(message)
    LogDanger(`[migration] ${message}`)

    return { status, duplicates }
  }
  const duplicates = await duplicatesNow()

  if (duplicates.length > 0) return await dirty('SKIPPED_DUPLICATES', duplicates)

  const create = spec.createSql.replace(/^CREATE UNIQUE INDEX /, d === 'postgres' ? 'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ' : 'CREATE UNIQUE INDEX IF NOT EXISTS ')
  let failure: string | null = null

  try {
    await exec(create)
  } catch (error) {
    // H7: un duplicado que entra en carrera, o el lock/statement timeout, hace fallar el CREATE y deja INVALID.
    // N29: cualquier otro error se relanza (umzug no registra la migración; el INVALID se borra al reintentar).
    if (!isExpectedDdlConflict(error)) throw error
    failure = error instanceof Error ? error.message : String(error)
  }
  if (failure !== null || (d === 'postgres' && (await validity()).get(spec.index) !== true)) {
    if (d === 'postgres') await dropInvalid()
    const raced = await duplicatesNow()

    if (raced.length > 0) return await dirty('SKIPPED_INVALID', raced)

    return await dirty(failure !== null ? 'SKIPPED_ERROR' : 'SKIPPED_INVALID', [failure ?? 'índice INVALID tras CREATE INDEX CONCURRENTLY'])
  }

  return { status: 'CREATED', duplicates: [] }
}
