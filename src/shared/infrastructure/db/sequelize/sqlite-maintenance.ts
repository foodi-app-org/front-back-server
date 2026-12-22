import { QueryTypes, type Sequelize } from 'sequelize'

/**
 * Background upkeep of the SQLite file, outside the path of a sale.
 *
 * WAL checkpoints: SQLite copies the WAL back into the database inside the COMMIT that crosses
 * the auto-checkpoint threshold, so one sale in every few pays for it (measured: it is what sets
 * the p95 of registering a sale, docs/bench/RESULTADOS.md). A PASSIVE checkpoint from here does
 * that work between sales and never blocks or waits for a writer or a reader; the automatic one
 * stays as the safety net.
 *
 * WAL watch: each checkpoint reports how many WAL frames are still waiting. A reader that never
 * ends (an orphan server on 2026-12-08) stops the WAL from being reset, and every commit then grows
 * it: it reached 97 GB and made every read ~100x slower. Past `walWarnFrames` waiting frames a
 * warning names the cause; past `walRestartFrames` a RESTART checkpoint is tried (bounded by the
 * busy timeout, at most once a minute). `wal()` exposes the last reading for diagnostics.
 *
 * PRAGMA optimize: keeps the planner statistics fresh. It needs an analysis limit: without one,
 * on this SQLite version it re-analyses whole tables (4 s at 100k sales; 2 ms with the limit).
 * Before 3.46 it only looks at tables the closing connection queried, so a table that was never
 * analysed (or an index created later) can stay without statistics for good; the planner then
 * guesses and may walk a whole table: a 416k-row sale_payments without statistics made the employee
 * analytics read every payment of the store (4 s → 7 ms once analysed). Each run first analyses, with
 * the same limit, up to `UNANALYZED_PER_RUN` tables that have an index without statistics.
 *
 * Stale statistics: statistics taken while a table was tiny (the first sale of a new store, the
 * close of the first day) stay until the table grows ~25x AND the closing connection queried it.
 * With "1 row" statistics the planner walks whole partitions in nested loops: the sales rollup over
 * 2 000 sales of one quarter took 618 s (0.02 s once analysed) and, running on the connection of
 * loose queries, it stopped every sale until SQLITE_BUSY (stage-6 load test). Every `statsMs` (60 s), and
 * shortly after start, each table whose estimate is below `STALE_MAX_ESTIMATE` rows is counted up
 * to `STALE_GROWTH`x its estimate (a bounded read) and re-analysed when it reached that size. A 10x
 * margin was not enough: estimates of 219 rows over 2 000 sales still slowed every sale ~10x.
 */
export interface SqliteMaintenanceOptions {
  checkpointMs?: number
  optimizeMs?: number
  /** Interval of the stale-statistics check (0 disables it). */
  statsMs?: number
  analysisLimit?: number
  /** Frames waiting in the WAL (not yet copied to the database) that trigger a warning. */
  walWarnFrames?: number
  /** Frames waiting that trigger a RESTART checkpoint attempt. */
  walRestartFrames?: number
  onError?: (message: string) => void
  onWarning?: (message: string) => void
}

/** Last checkpoint reading (frames of 4 KiB by default). */
export interface WalReading {
  at: string
  /** 1 when the checkpoint could not run to completion (a reader or writer was busy). */
  busy: number
  /** Frames in the WAL. */
  frames: number
  /** Frames copied back to the database. */
  checkpointed: number
  /** Since when frames have been waiting above the warning threshold (null when below). */
  stuckSince: string | null
}

export interface SqliteMaintenance {
  /** Runs one passive checkpoint now (no-op while another one is running). */
  checkpoint: () => Promise<void>
  optimize: () => Promise<void>
  /** Last WAL reading (null before the first checkpoint). */
  wal: () => WalReading | null
  /** Stops the timers and leaves the statistics up to date. */
  stop: () => Promise<void>
}

const DEFAULT_CHECKPOINT_MS = 1_000
const DEFAULT_OPTIMIZE_MS = 60 * 60_000
const DEFAULT_STATS_MS = 60_000
/** First stale-statistics check after start: before the first rollups pile up on stale plans. */
const STATS_FIRST_MS = 5_000
/** Tables estimated at or above this many rows are left to PRAGMA optimize. */
const STALE_MAX_ESTIMATE = 50_000
/** A table is stale once it holds this many times its estimated rows (and at least STALE_MIN_ROWS). */
const STALE_GROWTH = 2
const STALE_MIN_ROWS = 200
const DEFAULT_ANALYSIS_LIMIT = 400
const UNANALYZED_PER_RUN = 400
const quoteIdentifier = (name: string): string => `"${name.replace(/"/g, '""')}"`
/**
 * Tables already analysed by this process. An empty table gets no sqlite_stat1 row, so it would look
 * unanalysed forever and take the place of others in every run; it is analysed once per process.
 */
const analyzedBy = new WeakMap<Sequelize, Set<string>>()

/** Tables with at least one index that has no planner statistics (all indexed tables before the first ANALYZE). */
async function unanalyzedTables (instance: Sequelize): Promise<string[]> {
  const done = analyzedBy.get(instance) ?? new Set<string>()
  const [stat] = await instance.query<{ name: string }>(
    'SELECT "name" FROM sqlite_master WHERE "type" = \'table\' AND "name" = \'sqlite_stat1\'', { type: QueryTypes.SELECT, logging: false })
  const missing = stat ? 'AND NOT EXISTS (SELECT 1 FROM sqlite_stat1 s WHERE s."idx" = x."name")' : ''
  const rows = await instance.query<{ name: string }>(
    `SELECT DISTINCT x."tbl_name" AS "name" FROM sqlite_master x
      WHERE x."type" = 'index' AND x."tbl_name" NOT LIKE 'sqlite_%' ${missing}
      ORDER BY x."tbl_name"`, { type: QueryTypes.SELECT, logging: false })

  return rows.map(row => row.name).filter(name => !done.has(name)).slice(0, UNANALYZED_PER_RUN)
}

/** Tables analysed per managed transaction: keeps each turn in the write queue to a few milliseconds. */
const ANALYZE_CHUNK = 20

/**
 * ANALYZE writes sqlite_stat1, so it needs the write lock. Outside the app's serialized transactions it
 * collided with a sale (SQLITE_BUSY → "Verifica el pago original", stage-6 load test, 0.5 s after an
 * ANALYZE). Run inside managed transactions (they queue behind the sales); analysis_limit is set per
 * connection, so it is set inside each one.
 */
async function analyzeTables (instance: Sequelize, tables: readonly string[], analysisLimit: number, after?: (table: string) => void): Promise<void> {
  for (let i = 0; i < tables.length; i += ANALYZE_CHUNK) {
    const chunk = tables.slice(i, i + ANALYZE_CHUNK)

    await instance.transaction(async transaction => {
      await instance.query(`PRAGMA analysis_limit = ${Math.trunc(analysisLimit)}`, { logging: false, transaction })
      for (const table of chunk) {
        await instance.query(`ANALYZE ${quoteIdentifier(table)}`, { logging: false, transaction })
      }
    })
    // Only once the chunk is committed: a rollback undoes every ANALYZE of the chunk.
    if (after) for (const table of chunk) after(table)
  }
}

/** ANALYZE (bounded by `analysisLimit`) of the tables that have an index without statistics; returns them. */
export async function analyzeUnanalyzedTables (instance: Sequelize, analysisLimit: number = DEFAULT_ANALYSIS_LIMIT): Promise<string[]> {
  const tables = await unanalyzedTables(instance)
  const done = analyzedBy.get(instance) ?? new Set<string>()

  analyzedBy.set(instance, done)
  await analyzeTables(instance, tables, analysisLimit, table => done.add(table))

  return tables
}
/**
 * Tables whose planner estimate (first number of sqlite_stat1) is far below their real size.
 * Each count reads at most max(estimate × STALE_GROWTH, STALE_MIN_ROWS) rows.
 */
async function staleTables (instance: Sequelize, only?: (table: string) => boolean): Promise<string[]> {
  const [stat] = await instance.query<{ name: string }>(
    'SELECT "name" FROM sqlite_master WHERE "type" = \'table\' AND "name" = \'sqlite_stat1\'', { type: QueryTypes.SELECT, logging: false })

  if (!stat) return []

  const estimates = await instance.query<{ tbl: string, rows: number }>(
    `SELECT "tbl", MAX(CAST("stat" AS INTEGER)) AS "rows" FROM sqlite_stat1
      WHERE "tbl" NOT LIKE 'sqlite_%' GROUP BY "tbl" HAVING MAX(CAST("stat" AS INTEGER)) < :max ORDER BY "tbl"`,
    { type: QueryTypes.SELECT, logging: false, replacements: { max: STALE_MAX_ESTIMATE } })
  const stale: string[] = []

  for (const { tbl, rows } of estimates) {
    if (only && !only(tbl)) continue
    const cap = Math.max(Math.trunc(Number(rows)) * STALE_GROWTH, STALE_MIN_ROWS)
    // Bounded on purpose (LIMIT): never a full count of a big table.
    const [row] = await instance.query<{ n: number }>(
      `SELECT COUNT(*) AS "n" FROM (SELECT 1 FROM ${quoteIdentifier(tbl)} LIMIT ${cap})`, { type: QueryTypes.SELECT, logging: false })

    if (Number(row?.n ?? 0) >= cap) stale.push(tbl)
  }

  return stale
}

/**
 * ANALYZE (bounded by `analysisLimit`) of the tables whose statistics are far below their size; returns them.
 * `only` restricts the check (e.g. the sales rollup checks its own source tables before each sync).
 */
export async function analyzeStaleTables (instance: Sequelize, analysisLimit: number = DEFAULT_ANALYSIS_LIMIT, only?: (table: string) => boolean): Promise<string[]> {
  const tables = await staleTables(instance, only)

  await analyzeTables(instance, tables, analysisLimit)

  return tables
}

// 4 KiB pages: 16 384 frames ≈ 64 MiB (journal_size_limit), 262 144 ≈ 1 GiB.
const DEFAULT_WAL_WARN_FRAMES = 16_384
const DEFAULT_WAL_RESTART_FRAMES = 262_144
const RESTART_EVERY_MS = 60_000
const WARN_EVERY_MS = 60_000
const positive = (raw: string | undefined, fallback: number): number => {
  const value = Number(raw)

  return Number.isFinite(value) && value >= 0 ? value : fallback
}

export const maintenanceSettings = (env: NodeJS.ProcessEnv = process.env): Required<Omit<SqliteMaintenanceOptions, 'onError' | 'onWarning'>> => ({
  checkpointMs: positive(env.SQLITE_CHECKPOINT_INTERVAL_MS, DEFAULT_CHECKPOINT_MS),
  optimizeMs: positive(env.SQLITE_OPTIMIZE_INTERVAL_MS, DEFAULT_OPTIMIZE_MS),
  statsMs: positive(env.SQLITE_STATS_CHECK_INTERVAL_MS, DEFAULT_STATS_MS),
  analysisLimit: positive(env.SQLITE_ANALYSIS_LIMIT, DEFAULT_ANALYSIS_LIMIT) || DEFAULT_ANALYSIS_LIMIT,
  walWarnFrames: positive(env.SQLITE_WAL_WARN_FRAMES, DEFAULT_WAL_WARN_FRAMES) || DEFAULT_WAL_WARN_FRAMES,
  walRestartFrames: positive(env.SQLITE_WAL_RESTART_FRAMES, DEFAULT_WAL_RESTART_FRAMES) || DEFAULT_WAL_RESTART_FRAMES
})

const every = (ms: number, work: () => void): ReturnType<typeof setInterval> | null => {
  if (ms <= 0) return null
  const timer = setInterval(work, ms)

  if (typeof timer.unref === 'function') timer.unref()

  return timer
}

/**
 * An interval of 0 disables that task. The checkpoint and PRAGMA optimize run on the connection of loose
 * queries, never inside a transaction; optimize and the ANALYZE of tables hold a turn of the write queue.
 */
export function startSqliteMaintenance (instance: Sequelize, options: SqliteMaintenanceOptions = {}): SqliteMaintenance {
  const settings = { ...maintenanceSettings(), ...options }
  const report = (task: string, error: unknown): void =>
    options.onError?.(`SQLite ${task}: ${error instanceof Error ? error.message : String(error)}`)
  let stopped = false
  let checkpointing: Promise<void> | null = null
  let optimizing: Promise<void> | null = null
  let reading: WalReading | null = null
  let lastWarning = 0
  let lastRestart = 0
  const run = async (mode: 'PASSIVE' | 'RESTART'): Promise<{ busy: number, log: number, checkpointed: number } | undefined> => {
    const rows = await instance.query(`PRAGMA wal_checkpoint(${mode})`, { logging: false, type: QueryTypes.SELECT }) as Array<Record<string, unknown>>
    const row = rows[0]

    return row ? { busy: Number(row.busy ?? 0), log: Number(row.log ?? 0), checkpointed: Number(row.checkpointed ?? 0) } : undefined
  }
  const watch = async (): Promise<void> => {
    let result = await run('PASSIVE')

    if (!result || result.log < 0) return
    const now = Date.now()
    const waiting = (r: { log: number, checkpointed: number }): number => r.log - r.checkpointed

    if (waiting(result) >= settings.walRestartFrames && now - lastRestart >= RESTART_EVERY_MS) {
      lastRestart = now
      result = await run('RESTART').catch(() => result) ?? result
    }
    const stuck = waiting(result) >= settings.walWarnFrames

    reading = {
      at: new Date(now).toISOString(),
      busy: result.busy,
      frames: result.log,
      checkpointed: result.checkpointed,
      stuckSince: stuck ? (reading?.stuckSince ?? new Date(now).toISOString()) : null
    }
    if (stuck && now - lastWarning >= WARN_EVERY_MS) {
      lastWarning = now
      options.onWarning?.(`SQLite WAL: ${waiting(result)} páginas sin volcar (${result.log} en el WAL) desde ${reading.stuckSince}. ` +
        'Una lectura o transacción abierta (otro proceso del servidor, una consulta larga) impide reiniciar el WAL.')
    }
  }
  const checkpoint = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    checkpointing ??= watch()
      .catch(error => { report('checkpoint', error) })
      .finally(() => { checkpointing = null })

    return checkpointing
  }
  const runOptimize = async (): Promise<void> => {
    await analyzeUnanalyzedTables(instance, settings.analysisLimit)
    await analyzeStaleTables(instance, settings.analysisLimit)
    // PRAGMA optimize may run ANALYZE (writes sqlite_stat1), so it holds a turn of the write queue (the
    // managed transaction, DEFERRED: it takes no lock itself) and cannot collide with a sale. It runs on the
    // loose-query connection, not the transaction's: before 3.46 optimize only looks at the tables its own
    // connection queried (reports, rollup, analytics read on that one). Same limit, on that connection.
    await instance.transaction(async () => {
      await instance.query(`PRAGMA analysis_limit = ${Math.trunc(settings.analysisLimit)}`, { logging: false })
      await instance.query('PRAGMA optimize', { logging: false })
    })
  }
  let refreshing: Promise<void> | null = null
  const refreshStats = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    refreshing ??= analyzeStaleTables(instance, settings.analysisLimit)
      .then(tables => { if (tables.length) options.onWarning?.(`SQLite: estadísticas desactualizadas, re-analizadas: ${tables.length} tablas`) })
      .catch(error => { report('statistics', error) })
      .finally(() => { refreshing = null })

    return refreshing
  }
  const optimize = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    optimizing ??= runOptimize().catch(error => { report('optimize', error) }).finally(() => { optimizing = null })

    return optimizing
  }
  const first = settings.statsMs > 0 ? setTimeout(() => { void refreshStats() }, Math.min(STATS_FIRST_MS, settings.statsMs)) : null

  if (typeof first?.unref === 'function') first.unref()

  const timers = [every(settings.checkpointMs, () => { void checkpoint() }), every(settings.optimizeMs, () => { void optimize() }), every(settings.statsMs, () => { void refreshStats() })]

  return {
    checkpoint,
    optimize,
    wal: () => reading,
    stop: async () => {
      if (stopped) return
      for (const timer of timers) if (timer) clearInterval(timer)
      if (first) clearTimeout(first)
      await Promise.all([checkpointing, optimizing, refreshing])
      // "run PRAGMA optimize once, just prior to closing each database connection" (sqlite.org/pragma.html).
      await runOptimize().catch(error => { report('optimize', error) })
      stopped = true
    }
  }
}
