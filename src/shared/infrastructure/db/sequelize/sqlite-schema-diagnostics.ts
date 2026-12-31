/**
 * How big the schema of the SQLite file is and what it costs (ADR-P9).
 *
 * "database connection startup time and initial memory usage is proportional to the size of the
 * schema" (sqlite.org/limits.html). Every tenant adds ~100 tables and every partition adds more, so
 * this is measured at start-up and compared with thresholds; crossing one is reported, never acted
 * upon. Reads `sqlite_master` on a separate read-only connection: it never blocks a sale.
 */
export interface SchemaDiagnostics {
  tables: number
  indexes: number
  tenants: number
  /** Tables whose name marks them as a partition (`<table>_p_<period>`). */
  partitionTables: number
  schemaBytes: number
  /** Opening a new connection and running its first statement (the schema is parsed then). */
  openMs: number
  warnings: string[]
}

export interface SchemaThresholds { maxTables: number, maxOpenMs: number }

interface RawDatabase {
  get: (sql: string, callback: (error: Error | null, row?: Record<string, unknown>) => void) => void
  close: (callback: (error: Error | null) => void) => void
}

export const schemaThresholds = (env: NodeJS.ProcessEnv = process.env): SchemaThresholds => {
  const tables = Number(env.SQLITE_SCHEMA_WARN_TABLES)
  const openMs = Number(env.SQLITE_SCHEMA_WARN_OPEN_MS)

  return {
    // Measured: 5.380 tables (10 tenants, 10 years of quarterly partitions) open in ~52 ms on an M4.
    maxTables: Number.isFinite(tables) && tables > 0 ? tables : 5000,
    maxOpenMs: Number.isFinite(openMs) && openMs > 0 ? openMs : 50
  }
}

export async function diagnoseSqliteSchema (file: string, thresholds: SchemaThresholds = schemaThresholds()): Promise<SchemaDiagnostics> {
  const sqlite3 = require('sqlite3') as { Database: new (file: string, mode: number, cb: (error: Error | null) => void) => RawDatabase, OPEN_READONLY: number }
  const started = process.hrtime.bigint()
  const db = await new Promise<RawDatabase>((resolve, reject) => { const opened = new sqlite3.Database(file, sqlite3.OPEN_READONLY, error => (error ? reject(error) : resolve(opened))) })
  const get = (sql: string): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => db.get(sql, (error, row) => (error ? reject(error) : resolve(row ?? {}))))

  try {
    await get('SELECT 1 FROM sqlite_master LIMIT 1')
    const openMs = Number(process.hrtime.bigint() - started) / 1e6
    const row = await get(`SELECT
      sum(type = 'table') AS "tables",
      sum(type = 'index') AS "indexes",
      count(DISTINCT CASE WHEN type = 'table' AND name LIKE 'tenant\\_%' ESCAPE '\\' THEN substr(name, 1, instr(name, '.') - 1) END) AS "tenants",
      sum(type = 'table' AND name GLOB '*_p_[a0-9]*') AS "partitionTables",
      COALESCE(sum(length(sql)), 0) AS "schemaBytes"
      FROM sqlite_master`)
    const result = {
      tables: Number(row.tables ?? 0),
      indexes: Number(row.indexes ?? 0),
      tenants: Number(row.tenants ?? 0),
      partitionTables: Number(row.partitionTables ?? 0),
      schemaBytes: Number(row.schemaBytes ?? 0),
      openMs: Math.round(openMs * 100) / 100
    }
    const warnings: string[] = []

    if (result.tables > thresholds.maxTables) warnings.push(`SQLITE_SCHEMA_TABLES: ${result.tables} tablas (umbral ${thresholds.maxTables})`)
    if (result.openMs > thresholds.maxOpenMs) warnings.push(`SQLITE_SCHEMA_OPEN_MS: abrir una conexión tarda ${result.openMs} ms (umbral ${thresholds.maxOpenMs})`)

    return { ...result, warnings }
  } finally {
    await new Promise<void>(resolve => db.close(() => resolve()))
  }
}
