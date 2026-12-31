import { createHash } from 'node:crypto'

import { LogWarning } from '@shared/utils/logger.utils'
import { QueryTypes, type Sequelize } from 'sequelize'

import { PRODUCT_MODEL } from './models/sequelize-product.model'

/**
 * Índice de texto del nombre de producto, por comercio (tenant).
 *
 * SQL en texto plano a propósito: tablas virtuales FTS5, triggers y la extensión
 * pg_trgm no tienen representación en los modelos Sequelize.
 *
 * SQLite — FTS5 `trigram` con contenido externo (`content=product_models`):
 * - No duplica el texto: guarda solo el índice; la verificación final del `LIKE` lee la
 *   fila real. `detail=none` reduce el índice a la mitad (medido) sin cambiar resultados:
 *   el `LIKE` se vuelve a evaluar sobre el texto.
 * - Se sincroniza con triggers en la misma transacción que la escritura del producto.
 *   Solo `UPDATE OF "pName"` dispara la actualización: cambios de stock o precio no
 *   tocan el índice.
 * - Se enlaza por `rowid`. Una copia de la base que renumere `rowid` (p. ej. `.dump` +
 *   restaurar) lo deja desfasado: ejecutar `rebuildProductSearchIndex`. El repositorio
 *   vuelve a aplicar el `LIKE` sobre la fila, así que un desfase puede omitir filas pero
 *   nunca devolver una que no coincida.
 *
 * PostgreSQL — índice GIN `gin_trgm_ops` sobre `pName`: acelera el mismo `LIKE '%x%'`
 * sin cambiar la consulta. Si la extensión no se puede crear (permisos), se omite con un
 * aviso y la búsqueda sigue funcionando sin índice.
 */
const FTS_SUFFIX = 'product_name_fts'
const TRIGGERS = ['ai', 'ad', 'au'] as const
const quote = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`
const isTenant = (schemaName: string): boolean => schemaName !== 'public'

/** Nombre (global en el archivo SQLite) de la tabla FTS del comercio. */
export const productSearchFtsTable = (schemaName: string): string => `${schemaName}.${FTS_SUFFIX}`
const productTable = (schemaName: string): string => `${schemaName}.${PRODUCT_MODEL}`
const triggerName = (schemaName: string, kind: typeof TRIGGERS[number]): string => `${productSearchFtsTable(schemaName)}_${kind}`

/** Nombre del índice GIN en PostgreSQL (los nombres de índice son por schema). */
export const productSearchPgIndex = (schemaName: string): string =>
  `pts_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}_name_trgm`

const sqliteTableExists = async (db: Sequelize, name: string): Promise<boolean> =>
  (await db.query<{ name: string }>(
    'SELECT "name" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name',
    { type: QueryTypes.SELECT, replacements: { name } }
  )).length > 0
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
/** FTS5 o el tokenizador trigram ausentes en el SQLite enlazado (trigram requiere 3.34+). */
const UNSUPPORTED = /no such module: fts5|no such tokenizer|parse error in tokenize directive/i
const sqliteTriggers = (schemaName: string): string[] => {
  const fts = quote(productSearchFtsTable(schemaName))
  const table = quote(productTable(schemaName))

  return [
    `CREATE TRIGGER IF NOT EXISTS ${quote(triggerName(schemaName, 'ai'))} AFTER INSERT ON ${table} BEGIN
      INSERT INTO ${fts}(rowid, "pName") VALUES (new.rowid, new."pName");
    END`,
    `CREATE TRIGGER IF NOT EXISTS ${quote(triggerName(schemaName, 'ad'))} AFTER DELETE ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, "pName") VALUES ('delete', old.rowid, old."pName");
    END`,
    `CREATE TRIGGER IF NOT EXISTS ${quote(triggerName(schemaName, 'au'))} AFTER UPDATE OF "pName" ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, "pName") VALUES ('delete', old.rowid, old."pName");
      INSERT INTO ${fts}(rowid, "pName") VALUES (new.rowid, new."pName");
    END`
  ]
}

async function installSqlite (db: Sequelize, schemaName: string): Promise<boolean> {
  if (!await sqliteTableExists(db, productTable(schemaName))) return false
  const fts = productSearchFtsTable(schemaName)
  const created = !await sqliteTableExists(db, fts)

  try {
    // Una transacción: tabla, triggers y carga inicial quedan todos o ninguno.
    await db.transaction(async transaction => {
      if (created) {
        await db.query(
          `CREATE VIRTUAL TABLE ${quote(fts)} USING fts5("pName", content=${quote(productTable(schemaName))}, content_rowid='rowid', tokenize='trigram case_sensitive 0', detail=none)`,
          { transaction }
        )
      }
      for (const sql of sqliteTriggers(schemaName)) await db.query(sql, { transaction })
      if (created) await db.query(`INSERT INTO ${quote(fts)}(${quote(fts)}) VALUES ('rebuild')`, { transaction })
    })

    return true
  } catch (error) {
    if (!UNSUPPORTED.test(message(error))) throw error
    LogWarning(`[product-search] ${schemaName}: FTS5 trigram no disponible (${message(error)}); la búsqueda parcial usa LIKE`)

    return false
  }
}

const pgTrgmSchema = async (db: Sequelize): Promise<string | null> =>
  (await db.query<{ schema: string }>(
    'SELECT n.nspname AS "schema" FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = \'pg_trgm\'',
    { type: QueryTypes.SELECT }
  ))[0]?.schema ?? null

async function installPostgres (db: Sequelize, schemaName: string): Promise<boolean> {
  let extensionSchema = await pgTrgmSchema(db)

  if (!extensionSchema) {
    try {
      await db.query('CREATE EXTENSION IF NOT EXISTS pg_trgm')
    } catch (error) {
      LogWarning(`[product-search] ${schemaName}: no se pudo crear pg_trgm (${message(error)}); la búsqueda parcial queda sin índice`)

      return false
    }
    extensionSchema = await pgTrgmSchema(db)
    if (!extensionSchema) return false
  }
  await db.query(
    `CREATE INDEX IF NOT EXISTS ${quote(productSearchPgIndex(schemaName))} ON ${quote(schemaName)}.${quote(PRODUCT_MODEL)} USING gin ("pName" ${quote(extensionSchema)}.gin_trgm_ops)`
  )

  return true
}

/**
 * Crea (si falta) el índice de texto del comercio, sus triggers y la carga inicial.
 * Idempotente. Devuelve `false` si el motor no lo soporta: la búsqueda cae a `LIKE`.
 */
export async function installProductSearchIndex (db: Sequelize, schemaName: string): Promise<boolean> {
  if (!isTenant(schemaName)) return false
  const ready = db.getDialect() === 'sqlite' ? await installSqlite(db, schemaName) : db.getDialect() === 'postgres' ? await installPostgres(db, schemaName) : false

  forgetProductSearchIndex(schemaName)

  return ready
}

/** Quita el índice de texto y sus triggers (no la extensión pg_trgm, que puede ser compartida). */
export async function removeProductSearchIndex (db: Sequelize, schemaName: string): Promise<void> {
  if (!isTenant(schemaName)) return
  if (db.getDialect() === 'sqlite') {
    await db.transaction(async transaction => {
      for (const kind of TRIGGERS) await db.query(`DROP TRIGGER IF EXISTS ${quote(triggerName(schemaName, kind))}`, { transaction })
      await db.query(`DROP TABLE IF EXISTS ${quote(productSearchFtsTable(schemaName))}`, { transaction })
    })
  } else if (db.getDialect() === 'postgres') {
    await db.query(`DROP INDEX IF EXISTS ${quote(schemaName)}.${quote(productSearchPgIndex(schemaName))}`)
  }
  forgetProductSearchIndex(schemaName)
}

/** Reconstruye el índice desde `product_models` (tras restaurar una copia o ante un desfase). */
export async function rebuildProductSearchIndex (db: Sequelize, schemaName: string): Promise<boolean> {
  if (db.getDialect() === 'postgres') {
    if (!await hasProductSearchIndex(db, schemaName)) return installProductSearchIndex(db, schemaName)
    await db.query(`REINDEX INDEX ${quote(schemaName)}.${quote(productSearchPgIndex(schemaName))}`)

    return true
  }
  if (db.getDialect() !== 'sqlite') return false
  const fts = quote(productSearchFtsTable(schemaName))

  if (!await sqliteTableExists(db, productSearchFtsTable(schemaName))) return installProductSearchIndex(db, schemaName)
  await db.query(`INSERT INTO ${fts}(${fts}) VALUES ('rebuild')`)

  return true
}

/**
 * Verifica el índice contra `product_models` (SQLite: `integrity-check` con `rank = 1`,
 * que compara con la tabla de contenido). Recorre todo el catálogo: solo diagnóstico.
 */
export async function checkProductSearchIndex (db: Sequelize, schemaName: string): Promise<{ ok: boolean, detail?: string }> {
  if (db.getDialect() !== 'sqlite') return { ok: await hasProductSearchIndex(db, schemaName) }
  const fts = quote(productSearchFtsTable(schemaName))

  try {
    await db.query(`INSERT INTO ${fts}(${fts}, rank) VALUES ('integrity-check', 1)`)

    return { ok: true }
  } catch (error) {
    return { ok: false, detail: message(error) }
  }
}

/** Caché por proceso: positivo para siempre; negativo se revisa cada minuto (la migración puede llegar después). */
const NEGATIVE_TTL_MS = 60_000
const availability = new Map<string, { ready: boolean, at: number }>()

export function forgetProductSearchIndex (schemaName: string): void {
  availability.delete(schemaName)
}

/** ¿El comercio tiene su índice de texto? Consulta el catálogo del motor una vez por proceso. */
export async function hasProductSearchIndex (db: Sequelize, schemaName: string): Promise<boolean> {
  const cached = availability.get(schemaName)

  if (cached && (cached.ready || Date.now() - cached.at < NEGATIVE_TTL_MS)) return cached.ready
  let ready = false

  if (db.getDialect() === 'sqlite') {
    ready = await sqliteTableExists(db, productSearchFtsTable(schemaName))
  } else if (db.getDialect() === 'postgres') {
    ready = (await db.query(
      'SELECT 1 FROM pg_indexes WHERE schemaname = :schema AND indexname = :name',
      { type: QueryTypes.SELECT, replacements: { schema: schemaName, name: productSearchPgIndex(schemaName) } }
    )).length > 0
  }
  availability.set(schemaName, { ready, at: Date.now() })

  return ready
}
