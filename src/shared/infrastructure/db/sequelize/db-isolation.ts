import path from 'path'

/**
 * Aislamiento de pruebas y benchmarks. Sin efectos al importar: solo lee el entorno que recibe.
 *
 * - `POS_DB_ISOLATION_ROOT`: directorio autorizado. Si está definido, la base SQLite por defecto DEBE quedar dentro;
 *   si no, el proceso falla ANTES de crear el directorio o abrir SQLite.
 * - `POS_DB_ISOLATION_PG_DATABASE`: con el aislamiento activo y dialecto PostgreSQL, el nombre de la base debe ser
 *   exactamente este (la base desechable creada por el arnés).
 * - `POS_SKIP_DOTENV=true`: no se carga el `.env` del desarrollador.
 */
export const ISOLATION_ROOT_ENV = 'POS_DB_ISOLATION_ROOT'
export const ISOLATION_PG_ENV = 'POS_DB_ISOLATION_PG_DATABASE'
export const SKIP_DOTENV_ENV = 'POS_SKIP_DOTENV'

export class DbIsolationError extends Error {
  readonly code = 'POS_DB_ISOLATION_VIOLATION'

  constructor (message: string) {
    super(message)
    this.name = 'DbIsolationError'
  }
}

type Env = Readonly<Record<string, string | undefined>>

export const shouldLoadDotenv = (env: Env = process.env): boolean => env[SKIP_DOTENV_ENV] !== 'true'

/** true si `target` es `root` o está debajo de él (rutas resueltas; sin seguir enlaces). */
export function isInside (root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target))

  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** Lanza si hay aislamiento activo y el directorio de datos SQLite queda fuera del directorio autorizado. */
export function assertIsolatedDataPath (dataDir: string, env: Env = process.env): void {
  const root = env[ISOLATION_ROOT_ENV]

  if (root === undefined || root === '') return
  if (!isInside(root, dataDir)) {
    throw new DbIsolationError(`Aislamiento: la base SQLite (${dataDir}) está fuera del directorio autorizado (${root}). No se abrió ni se creó nada.`)
  }
}

/** Lanza si hay aislamiento activo y la base PostgreSQL no es la desechable declarada por el arnés. */
export function assertIsolatedPostgres (database: string | undefined, env: Env = process.env): void {
  const root = env[ISOLATION_ROOT_ENV]

  if (root === undefined || root === '') return
  const allowed = env[ISOLATION_PG_ENV]

  if (!allowed || database !== allowed) {
    throw new DbIsolationError(`Aislamiento: la base PostgreSQL «${database ?? ''}» no es la base desechable autorizada. No se abrió ninguna conexión.`)
  }
}
