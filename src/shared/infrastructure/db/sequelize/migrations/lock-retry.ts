/** H3/H6 (lote 5): DDL sobre tablas calientes sin esperar indefinidamente un lock. */
export const PG_LOCK_TIMEOUT = 'SET LOCAL lock_timeout = \'5s\''

type DbError = { parent?: { code?: string }, original?: { code?: string }, code?: string, message?: string, name?: string } | null

/** SQLSTATE del error (Sequelize lo deja en `parent`/`original`; el driver, en `code`). */
export const dbErrorCode = (error: unknown): string | undefined => {
  const e = error as DbError

  return e?.parent?.code ?? e?.original?.code ?? e?.code
}

/** `55P03` lock_not_available (vence lock_timeout) o cancelación por statement_timeout (`57014`). */
export const isLockTimeout = (error: unknown): boolean => {
  const code = dbErrorCode(error)

  return code === '55P03' || code === '57014' || /lock timeout|canceling statement due to (lock|statement) timeout/i.test(String((error as DbError)?.message ?? ''))
}

/**
 * N29 (lote 5): conflictos ESPERADOS de un DDL de índice/FK sobre datos vivos, que una migración puede tolerar
 * (LogDanger + registrada; el repair la completa): lock/statement timeout, unique violation (23505, o su
 * equivalente SQLite) y los `extra` del caller (p. ej. 23503 al validar una FK). Cualquier otro error (SQL
 * mal escrito, permission denied, dialecto, pool, catálogo) NO es esperado: se relanza para que umzug no
 * registre la migración y se reintente.
 */
export const isExpectedDdlConflict = (error: unknown, extra: readonly string[] = []): boolean => {
  const code = dbErrorCode(error)

  return isLockTimeout(error) || code === '23505' || code === 'SQLITE_CONSTRAINT' ||
    (error as DbError)?.name === 'SequelizeUniqueConstraintError' || (code !== undefined && extra.includes(code))
}

/**
 * H6: `ADD COLUMN` nullable es instantáneo pero pide ACCESS EXCLUSIVE; con `lock_timeout` puede vencer si hay
 * una transacción larga. Se reintenta `attempts` veces con espera corta (solo lock/statement timeout); si aun
 * así vence, se LANZA y la migración no queda registrada. El runner marca el tenant como desactualizado
 * (`isTenantSchemaOutdated`): el registro de venta lo rechaza con TENANT_SCHEMA_OUTDATED y un reintento en
 * segundo plano con backoff vuelve a migrarlo (N30). Otros errores se relanzan de inmediato.
 */
export async function withLockRetry<T> (fn: () => Promise<T>, attempts = 3, waitMs = 500): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (!isLockTimeout(error) || attempt >= attempts) throw error
      await new Promise(resolve => setTimeout(resolve, waitMs * attempt))
    }
  }
}
