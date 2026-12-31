// Solo al ejecutar desde el código fuente y sin otro compilador registrado: un segundo registro transpila cada archivo
// dos veces. 'must-exclude' evita que pkg meta ts-node y TypeScript en el binario.
if (__filename.endsWith('.ts') && !(Symbol.for('ts-node.register.instance') in process)) {
  const { register } = (require as (id: string, pkgHint: string) => typeof import('ts-node'))('ts-node', 'must-exclude')

  register({ transpileOnly: true })
}

import glob from 'fast-glob'
import path from 'path'
import { QueryInterface, STRING } from 'sequelize'
import { SequelizeStorage, Umzug } from 'umzug'

import { ConsoleLogger } from '../../../logger/console.logger'
import connect from '../sequelize.connect'

const sequelize = connect()

export enum MigrationFolder {
  Tenanted = 'tenanted',
  Public = 'public',
  Private = 'private',
  Empty = ''
}

export enum MigrationType {
  All = 'all',
  DDL = 'ddl',
  DML = 'dml',
  PUBLIC = 'public',
}

/**
 * Orden de ejecución: por basename (el timestamp `YYYYMMDDhhmmss-…` del nombre) y, a igual nombre, por ruta.
 * `fast-glob` devuelve el orden de `readdir`, que en ext4 es por hash: sin ordenar, "165000 antes que 170000"
 * dependería del sistema de archivos. No cambia nada en tenants existentes: Umzug ya registra por nombre lo
 * aplicado y solo corre lo pendiente (ahora en orden).
 */
export const sortMigrationPaths = (paths: readonly string[]): string[] => {
  const sorted = [...paths].sort((a, b) => {
    const byName = path.basename(a).localeCompare(path.basename(b), 'en')

    return byName !== 0 ? byName : a.localeCompare(b, 'en')
  })
  // La FK del carrito apunta al snapshot vendido, cuya DDL histórica tiene fecha posterior.
  // PostgreSQL exige crear el destino primero. Se conservan los nombres registrados por Umzug.
  const cart = sorted.findIndex(file => /^20250811234105-shopping-cart-store\./.test(path.basename(file)))
  const sold = sorted.findIndex(file => /^20250921030525-products-store-sold\./.test(path.basename(file)))

  if (cart >= 0 && sold > cart) sorted.splice(cart, 0, sorted.splice(sold, 1)[0])

  return sorted
}

/**
 * Example data that new tenants no longer receive. The file and its name stay (Umzug has them registered in every
 * existing tenant) and it is still recorded as applied, but its `up` does nothing. Existing data is not touched.
 * - 20250807150152: ten made-up restaurant categories for any kind of store; 20261229120000 creates the default one.
 * - 20250817235642: ten made-up tables; each store creates its own in the initial setup, and a shop has none.
 */
export const RETIRED_SEEDS: ReadonlySet<string> = new Set([
  '20250807150152-bulk-insert-category_products',
  '20250817235642-insert-store-tables.migration'
])

/**
 * Get migration paths for all modules by type (ddl or dml).
 *
 * @param type - Migration type: 'ddl' | 'dml' | 'public'
 * @returns {Promise<string[]>} List of absolute migration paths
 */
export const getMigrationPaths = async (type: MigrationType): Promise<string[]> => {
  const normalize = (p: string) => p.replace(/\\/g, '/')
  const extension = path.extname(__filename)
  const resolvePattern = (segment: string) =>
    path.resolve(__dirname, `../../../../../modules/**/infrastructure/db/sequelize/migrations/${segment}/*${extension}`)
  // Test/spec files pueden convivir junto a las migraciones (ej. una prueba de
  // integración del índice que instala una migración). NO son migraciones: si
  // el glob los recoge, Umzug hace `require()` del archivo y se ejecuta código
  // que depende de globales de Jest (`describe`/`it`), lanzando
  // "describe is not defined" al correr las migraciones del tenant. Los
  // excluimos en el origen para que el runner solo vea migraciones reales.
  const ignore = ['**/*.test.*', '**/*.spec.*', '**/*.d.ts']
  const globMigrations = async (pattern: string) => sortMigrationPaths(await glob(pattern, { ignore }))

  if (type === MigrationType.All) {
    // concat DDL + DML
    const [ddl, dml] = await Promise.all([
      getMigrationPaths(MigrationType.DDL),
      getMigrationPaths(MigrationType.DML)
    ])

    return [...ddl, ...dml]
  }

  if (type === MigrationType.PUBLIC) {
    // public/ddl + public/dml
    const patterns = [
      resolvePattern(`${MigrationType.PUBLIC}/${MigrationType.DDL}`),
      resolvePattern(`${MigrationType.PUBLIC}/${MigrationType.DML}`)
    ].map(normalize)
    // Cada pase ordenado por timestamp; public/ddl siempre antes que public/dml.
    const results = await Promise.all(patterns.map(p => globMigrations(p)))

    return results.flat()
  }

  // DDL or DML (u otros tipos futuros)
  return globMigrations(normalize(resolvePattern(type)))
}

/**
 * Builds a configured Umzug migrator for a given schema and migration type (DDL or DML).
 *
 * @param {string} schemaName - The DB schema to apply migrations on.
 * @param {MigrationType} type - Migration type: ddl | dml.
 * @returns {Promise<Umzug<QueryInterface>>} - Configured Umzug instance.
 */
export const createUmzugMigrator = async (
  schemaName: MigrationFolder = MigrationFolder.Public,
  type: MigrationType = MigrationType.All,
  customMigrationFiles: string[] = []
): Promise<Umzug<QueryInterface>> => {
  const logger = new ConsoleLogger()

  logger.info(`Creating Umzug migrator for schema: ${schemaName}, type: ${type}`)
  // Get all migration paths
  const allMigrations = await getMigrationPaths(MigrationType.All)
  const migrationFiles = customMigrationFiles.length > 0
    ? customMigrationFiles
    : allMigrations

  logger.info(`Found ${migrationFiles.length} migration files.`)

  if (migrationFiles.length === 0) {
    logger.warn('No migration files found. Ensure the glob patterns are correct.')
    throw new Error('No migration files found.')
  }

  // Define a tracking model per schema + type
  const model = sequelize.define(
    `MigrationsMeta_${type}`,
    {
      name: {
        type: STRING,
        allowNull: false,
        unique: true,
        primaryKey: true
      }
    },
    {
      schema: schemaName,
      modelName: `migrations_meta_${type}`,
      underscored: true,
      charset: 'utf8',
      collate: 'utf8_unicode_ci'
    }
  )

  return new Umzug<QueryInterface>({
    migrations: migrationFiles.map(file => {
      // Compiled migrations are included by pkg's build/**/*.js script glob.
      const migration = (require as (id: string, pkgHint: string) => {
        up: (context: QueryInterface, schema: string) => Promise<void>
        down: (context: QueryInterface, schema: string) => Promise<void>
      })(file, 'must-exclude')
      const name = path.basename(file, path.extname(file))

      return {
        name,
        up: async ({ context }: { context: QueryInterface }) => {
          if (!RETIRED_SEEDS.has(name)) await migration.up(context, schemaName)
        },
        down: async ({ context }: { context: QueryInterface }) =>
          migration.down(context, schemaName)
      }
    }),
    context: sequelize.getQueryInterface(), // ahora sí es el QueryInterface real
    storage: new SequelizeStorage({ model }),
    logger: console
  })

}

/**
 * Runs DDL migrations first, then DML migrations.
 *
 * @param {MigrationFolder} schemaName - The schema where migrations are applied.
 */
export const runMigrations = async (
  schemaName: MigrationFolder = MigrationFolder.Public
): Promise<void> => {
  console.log('🚀 Running DDL migrations...')
  const ddlMigrator = await createUmzugMigrator(schemaName, MigrationType.DDL)

  await ddlMigrator.up()

  console.log('🚀 Running DML migrations...')
  const dmlMigrator = await createUmzugMigrator(schemaName, MigrationType.DML)

  await dmlMigrator.up()

  console.log('✅ All migrations completed successfully!')
}

/**
 * Applies the pending `public` migrations (public/ddl + public/dml) on the
 * default schema. Idempotent: Umzug tracks applied migrations in its meta
 * table, so tables/seeds are created only when missing. Intended to be called
 * at application bootstrap so the `public.*` tables and their seed data exist
 * without running the migration CLI manually.
 */
export const runPublicMigrations = async (): Promise<void> => {
  const customMigrationFiles = await getMigrationPaths(MigrationType.PUBLIC)

  if (customMigrationFiles.length === 0) {
    return
  }
  const umzug = await createUmzugMigrator(
    MigrationFolder.Public,
    MigrationType.PUBLIC,
    customMigrationFiles
  )

  await umzug.up()
}
