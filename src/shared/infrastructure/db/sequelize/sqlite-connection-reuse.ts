import type { Sequelize } from 'sequelize'

/**
 * Sequelize opens one physical SQLite connection per transaction and closes it at the end.
 * Every new connection parses the whole schema ("database connection startup time and initial
 * memory usage is proportional to the size of the schema", sqlite.org/limits.html), so that cost
 * was paid on every sale and grows with each tenant and each partition.
 *
 * Here a finished transaction hands its connection to a small idle pool and the next transaction
 * takes it from there: the schema is parsed once per connection, not once per transaction.
 *
 * Safety:
 *  - A connection is pooled only after Sequelize released it (COMMIT or ROLLBACK already issued).
 *    A defensive ROLLBACK runs anyway: if a transaction was still open it is undone and reported,
 *    never inherited by the next sale.
 *  - A connection is handed to exactly one transaction at a time: it leaves the idle pool
 *    synchronously, before any await.
 *  - Sequelize rejects any query issued on a transaction that already committed or rolled back,
 *    so a late statement cannot reach the connection after it was handed to another transaction
 *    (covered by the tests of this module).
 *  - Connection-scoped settings (busy_timeout, synchronous) stay as they were set when the
 *    connection was opened. Settings that alter statement behaviour (foreign_keys, query_only,
 *    legacy_alter_table, defer_foreign_keys) are verified on release; a connection that is not
 *    in its normal state is closed instead of pooled.
 *  - `SQLITE_TX_CONNECTION_POOL=0` restores one connection per transaction.
 */
const DEFAULT_IDLE_CONNECTIONS = 2
const DEFAULT_CONNECTION_KEY = 'default'

interface SqliteConnection {
  uuid?: string
  exec: (sql: string, callback: (error: Error | null) => void) => void
  get: (sql: string, callback: (error: Error | null, row?: Record<string, unknown>) => void) => void
  close: (callback?: (error: Error | null) => void) => void
}

interface SqliteConnectionManager {
  connections: Record<string, SqliteConnection>
  getConnection: (options?: { uuid?: string }) => Promise<SqliteConnection>
  releaseConnection: (connection: SqliteConnection, force?: boolean) => Promise<void>
  close?: () => Promise<void>
}

export interface SqliteConnectionReuseStats {
  opened: number
  reused: number
  idle: number
  leakedTransactions: number
  /** Connections closed instead of pooled because their settings were not the normal ones. */
  discarded: number
}

const NO_ACTIVE_TRANSACTION = /no transaction is active/i

export const idleConnectionLimit = (raw: string | undefined = process.env.SQLITE_TX_CONNECTION_POOL): number => {
  if (raw === undefined || raw.trim() === '') return DEFAULT_IDLE_CONNECTIONS
  const parsed = Number(raw)

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_IDLE_CONNECTIONS
}

/** Ends whatever the previous owner left open. Resolves true when there was nothing to undo. */
const rollbackLeftovers = (connection: SqliteConnection): Promise<boolean> =>
  new Promise((resolve, reject) => {
    connection.exec('ROLLBACK', error => {
      if (!error) return resolve(false)
      if (NO_ACTIVE_TRANSACTION.test(error.message)) return resolve(true)
      reject(error)
    })
  })
/**
 * Settings that change how statements behave and that a migration or a diagnostic may have left
 * switched on this connection. A connection that is not in its normal state is closed, not pooled:
 * the next sale must never run with foreign keys off, in read-only mode or with legacy ALTER rules.
 */
const NORMAL_STATE_SQL = `SELECT
  (SELECT "foreign_keys" FROM pragma_foreign_keys) AS "foreignKeys",
  (SELECT "query_only" FROM pragma_query_only) AS "queryOnly",
  (SELECT "legacy_alter_table" FROM pragma_legacy_alter_table) AS "legacyAlter",
  (SELECT "defer_foreign_keys" FROM pragma_defer_foreign_keys) AS "deferForeignKeys"`
const inNormalState = (connection: SqliteConnection): Promise<boolean> =>
  new Promise(resolve => {
    connection.get(NORMAL_STATE_SQL, (error, row) => {
      if (error || !row) return resolve(false)
      resolve(Number(row.foreignKeys) === 1 && Number(row.queryOnly) === 0 && Number(row.legacyAlter) === 0 && Number(row.deferForeignKeys) === 0)
    })
  })
const closeQuietly = (connection: SqliteConnection): Promise<void> =>
  new Promise(resolve => { connection.close(() => resolve()) })

/**
 * Makes transactions reuse physical connections. Must be installed BEFORE any wrapper that
 * configures a connection the first time it is handed out, so that wrapper sees each physical
 * connection once.
 *
 * @returns a reader of the pool counters (tests and health checks).
 */
export function reuseSqliteTransactionConnections (
  instance: Sequelize,
  options: { maxIdle?: number, onLeak?: (message: string) => void } = {}
): () => SqliteConnectionReuseStats {
  const maxIdle = options.maxIdle ?? idleConnectionLimit()
  const manager = instance.connectionManager as unknown as SqliteConnectionManager
  const idle: SqliteConnection[] = []
  const stats = { opened: 0, reused: 0, leakedTransactions: 0, discarded: 0 }
  const read = (): SqliteConnectionReuseStats => ({ ...stats, idle: idle.length })

  if (maxIdle === 0) return read

  const getConnection = manager.getConnection.bind(manager)
  const releaseConnection = manager.releaseConnection.bind(manager)
  const isTransactional = (uuid: string | undefined): uuid is string => Boolean(uuid) && uuid !== DEFAULT_CONNECTION_KEY
  // Sequelize does not wait for releaseConnection: a transaction starting right after another one
  // ended waits here for that connection to be checked instead of opening a second one.
  const resetting = new Set<Promise<void>>()

  manager.getConnection = async (requested = {}) => {
    const uuid = requested.uuid

    if (isTransactional(uuid) && !manager.connections[uuid]) {
      if (idle.length === 0 && resetting.size > 0) await Promise.race(resetting)
      const pooled = idle.pop()

      if (pooled) {
        // Same bookkeeping Sequelize does for a connection it opened itself.
        manager.connections[uuid] = pooled
        stats.reused++

        return pooled
      }
      stats.opened++
    }

    return getConnection(requested)
  }

  manager.releaseConnection = async (connection, force) => {
    const uuid = connection.uuid

    if (force === true || !isTransactional(uuid) || idle.length + resetting.size >= maxIdle) return releaseConnection(connection, force)
    // Out of the registry first: nobody can be handed this connection while it is being checked.
    delete manager.connections[uuid]
    connection.uuid = undefined
    const reset = (async () => {
      try {
        const clean = await rollbackLeftovers(connection)

        if (!clean) {
          stats.leakedTransactions++
          options.onLeak?.('SQLite: una transacción seguía abierta al liberar su conexión; se revirtió antes de reutilizarla')
        }
        if (!(await inNormalState(connection))) {
          stats.discarded++
          options.onLeak?.('SQLite: una conexión quedó con ajustes alterados (claves foráneas, solo lectura o ALTER heredado); se cerró en vez de reutilizarla')
          await closeQuietly(connection)
        } else if (idle.length < maxIdle) idle.push(connection)
        else await closeQuietly(connection)
      } catch {
        // A connection that cannot be reset is not reused.
        await closeQuietly(connection)
      }
    })()

    resetting.add(reset)
    try { await reset } finally { resetting.delete(reset) }
  }

  const close = manager.close?.bind(manager)

  manager.close = async () => {
    await Promise.all(resetting)
    await Promise.all(idle.splice(0).map(closeQuietly))
    if (close) await close()
  }

  return read
}
