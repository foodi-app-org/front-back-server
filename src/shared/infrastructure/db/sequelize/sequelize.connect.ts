/* eslint-disable no-console */
// src/infrastructure/db/index.ts

import { AsyncLocalStorage } from 'async_hooks'
import dotenv from 'dotenv'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Options, Sequelize } from 'sequelize'

import { loadDesktopEnv } from '../../../../configs/desktop-env'
import {
  assertIsolatedDataPath, assertIsolatedPostgres, shouldLoadDotenv
} from './db-isolation'
import { installPostgresSchemaIntrospection } from './postgres-schema-introspection'
import { reuseSqliteTransactionConnections } from './sqlite-connection-reuse'

// Pruebas y benchmarks fijan POS_SKIP_DOTENV=true: el .env del desarrollador no debe decidir a qué base se conectan.
if (shouldLoadDotenv()) {
  dotenv.config({
    path: path.join(__dirname, '../../../../../.env')
  })
}
// Binario de escritorio: configuración no secreta empaquetada (el .env ya no viaja en el binario).
loadDesktopEnv()

/**
 * Base path where persistent data is stored
 */
export const PATH_EXTERNAL_OS: string = String(process.env.PATH_EXTERNAL_OS)

/**
 * Flag to determine if SQLite is used
 */
export const useSQLITE: boolean = process.env.DIALECT_DB === 'sqlite'

/**
 * Sequelize instance (singleton)
 */
let sequelize: Sequelize | null = null

/**
 * Returns a safe writable path for storing persistent data.
 */
function getWritablePath(): string {
  const basePath = path.join(os.homedir(), PATH_EXTERNAL_OS)

  // Con aislamiento activo (pruebas, benchmarks) una ruta fuera del directorio autorizado se rechaza ANTES de crearla.
  assertIsolatedDataPath(basePath)
  if (!fs.existsSync(basePath)) {
    fs.mkdirSync(basePath, { recursive: true })
  }

  return basePath
}

const userDataPath: string = getWritablePath()
const sqliteDatabasePath: string = path.join(userDataPath, 'database.sqlite')

/** Where the SQLite file and its automatic backups live (null on other dialects). */
export const sqliteFiles = (): { database: string, backups: string } | null =>
  useSQLITE ? { database: sqliteDatabasePath, backups: path.join(userDataPath, 'backups') } : null

/**
 * Opt-in diagnosis of slow SQLite statements (SQLITE_SLOW_QUERY_MS > 0): logs to stderr the statements
 * slower than the threshold, truncated. Off by default: the SQL may carry business values.
 */
const SQLITE_SLOW_QUERY_MS: number = Number(process.env.SQLITE_SLOW_QUERY_MS) || 0
const slowQueryLogging = (sql: string, ms?: number): void => {
  if ((ms ?? 0) >= SQLITE_SLOW_QUERY_MS) console.warn(`[sqlite lenta] ${ms} ms ${sql.replace(/\s+/g, ' ').slice(0, 600)}`)
}
/**
 * Sequelize connection configuration
 */
const connectConfig: Options = useSQLITE
  ? {
      dialect: 'sqlite',
      storage: sqliteDatabasePath,
      logging: SQLITE_SLOW_QUERY_MS > 0 ? slowQueryLogging : false,
      benchmark: SQLITE_SLOW_QUERY_MS > 0,
      // The domain logic queries tables under the `public` schema
      // (e.g. Model.schema('public')). SQLite has no native schemas, so we set
      // it as the default schema: sync() then creates tables as `public.<table>`
      // and `.schema('public')` queries resolve correctly.
      define: {
        schema: 'public'
      },
      dialectOptions: {
        useUTC: false
      }
    }
  : {
      host: process.env.HOST_DB,
      port: Number(process.env.PORT_DB),
      dialect: (process.env.DIALECT_DB as any) || 'postgres',
      logging: false,
      dialectOptions:
        process.env.USE_SSL_CONNECTION === 'true'
          ? {
              ssl: {
                require: true,
                rejectUnauthorized: false
              }
            }
          : {}
    }
/**
 * Milliseconds a SQLite statement waits for the write lock before SQLITE_BUSY.
 * Keep it SHORT: node-sqlite3 waits inside libuv's 4-thread pool, so several
 * blocked registers can starve the transaction that holds the lock until the
 * timeout expires. Sequelize then retries SQLITE_BUSY up to 5 times. Managed
 * transactions are also queued (below), so this mostly covers unmanaged ones.
 */
const SQLITE_BUSY_TIMEOUT_MS: number = Number(process.env.SQLITE_BUSY_TIMEOUT_MS) || 250

/**
 * Durability of a committed transaction. In WAL mode NORMAL never corrupts the database, but
 * "transactions are no longer durable and might rollback following a power failure or hard reset"
 * (sqlite.org/wal.html): a sale already confirmed to the cashier could vanish. FULL syncs the WAL
 * on every commit. It is SQLite's own default; NORMAL remains available only as an explicit,
 * measured choice (SQLITE_SYNCHRONOUS=NORMAL).
 */
export const sqliteSynchronous = (raw: string | undefined = process.env.SQLITE_SYNCHRONOUS): 'FULL' | 'NORMAL' | 'EXTRA' => {
  const value = String(raw ?? '').trim().toUpperCase()

  return value === 'NORMAL' || value === 'EXTRA' ? value : 'FULL'
}

/**
 * WAL lets readers work while one writer commits. The setting is per connection and cannot change
 * inside a transaction, so it is applied when each connection is first handed out.
 */
/**
 * Pages of WAL after which a COMMIT also checkpoints (SQLite's default is 1000). The background
 * PASSIVE checkpoint (sqlite-maintenance.ts) does that work between sales; this larger threshold is
 * the safety net for when it cannot keep up. Measured at a register's pace: p95 of a sale 177 → 113 ms.
 * Per connection, like journal_size_limit, which caps the WAL file left on disk after a checkpoint.
 */
const SQLITE_WAL_AUTOCHECKPOINT_PAGES: number = Number(process.env.SQLITE_WAL_AUTOCHECKPOINT_PAGES) || 4000
const SQLITE_JOURNAL_SIZE_LIMIT_BYTES: number = Number(process.env.SQLITE_JOURNAL_SIZE_LIMIT_BYTES) || 64 * 1024 * 1024
const SQLITE_PRAGMAS: string = [
  `PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`,
  'PRAGMA journal_mode = WAL;',
  `PRAGMA synchronous = ${sqliteSynchronous()};`,
  `PRAGMA wal_autocheckpoint = ${Math.trunc(SQLITE_WAL_AUTOCHECKPOINT_PAGES)};`,
  `PRAGMA journal_size_limit = ${Math.trunc(SQLITE_JOURNAL_SIZE_LIMIT_BYTES)};`
].join(' ')

/**
 * Sequelize opens one SQLite connection per transaction and has no
 * `afterConnect` hook for this dialect, so pragmas are applied the first
 * time each connection is handed out.
 */
function applySqlitePragmas(instance: Sequelize): void {
  const manager = instance.connectionManager as any
  const getConnection = manager.getConnection.bind(manager)
  const ready = new WeakMap<object, Promise<void>>()

  manager.getConnection = async (options?: unknown) => {
    const connection = await getConnection(options)
    let pending = ready.get(connection)

    if (!pending) {
      pending = new Promise<void>((resolve, reject) => {
        connection.exec(SQLITE_PRAGMAS, (error: Error | null) => (error ? reject(error) : resolve()))
      })
      ready.set(connection, pending)
    }
    await pending

    return connection
  }
}

/**
 * SQLite admits one writer. Every register talks to this same process, so managed
 * transactions are queued here instead of fighting over the file lock: contention
 * otherwise ends in busy waits that starve node-sqlite3's thread pool and, under
 * load, in SQLITE_BUSY failures (12 concurrent sales: several failed without the
 * queue, all succeed with it). A transaction opened inside another one, in the
 * same async flow, runs directly so nesting cannot deadlock on the queue.
 * Unmanaged `transaction()` calls are left as they were.
 */
function serializeSqliteTransactions(instance: Sequelize): void {
  const inside = new AsyncLocalStorage<true>()
  let tail: Promise<unknown> = Promise.resolve()
  const transaction = instance.transaction.bind(instance) as (...args: unknown[]) => Promise<unknown>

  ;(instance as any).transaction = (optionsOrWork?: unknown, maybeWork?: unknown) => {
    const work = typeof optionsOrWork === 'function' ? optionsOrWork : maybeWork

    if (typeof work !== 'function' || inside.getStore()) {
      return transaction(...[optionsOrWork, maybeWork].filter(arg => arg !== undefined))
    }
    const run = tail.then(() => inside.run(true, () =>
      typeof optionsOrWork === 'function' ? transaction(work) : transaction(optionsOrWork, work)))

    tail = run.catch(() => undefined)

    return run
  }
}

/**
 * Initialize and return Sequelize instance
 * @returns {Sequelize} Singleton Sequelize instance
 */
export function connect(): Sequelize {
  try {
    if (sequelize) return sequelize

    if (useSQLITE) {
      console.info('🔗 Using SQLite database')
      console.info(`📁 DB Path: ${sqliteDatabasePath}`)
      sequelize = new Sequelize(connectConfig)
      // First, so the pragma wrapper below still sees each physical connection once.
      reuseSqliteTransactionConnections(sequelize, { onLeak: message => console.warn(message) })
      applySqlitePragmas(sequelize)
      serializeSqliteTransactions(sequelize)
    } else {
      assertIsolatedPostgres(process.env.NAME_DB)
      console.info('🔗 Using PostgreSQL database')
      sequelize = new Sequelize(
        process.env.NAME_DB || '',
        process.env.USER_DB || '',
        process.env.PASS_DB || '',
        connectConfig
      )
    }

    installPostgresSchemaIntrospection(sequelize)

    return sequelize
  } catch (error) {
    if (error instanceof Error && error.name === 'DbIsolationError') throw error
    throw new Error(error instanceof Error ? error.message : 'Database connection error')
  }
}

export default connect
