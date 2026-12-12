import fs from 'fs'
import path from 'path'

/**
 * Online backups of the SQLite file with a verified result.
 *
 * Copying the file with the operating system while the application writes "might contain some
 * old and some new content, and thus be corrupt" (sqlite.org/howtocorrupt.html). SQLite's backup
 * API yields "a bit-wise identical copy of the source database as it was when the copying
 * commenced" (sqlite.org/backup.html) while sales keep being registered.
 *
 * A backup only counts once it has been opened and checked; until then it is a `.partial` file.
 * Only backups created here (by name) are ever rotated out. Nothing else in the folder is touched.
 */
export interface BackupManifest {
  file: string
  createdAt: string
  bytes: number
  pages: number
  tables: number
  quickCheck: string
  foreignKeyViolations: number
  durationMs: number
}

export interface BackupOptions {
  /** How many verified backups to keep. */
  keep?: number
  now?: () => Date
}

interface RawDatabase {
  all: (sql: string, callback: (error: Error | null, rows: Array<Record<string, unknown>>) => void) => void
  close: (callback: (error: Error | null) => void) => void
  backup: (file: string, callback?: (error: Error | null) => void) => {
    step: (pages: number, callback: (error: Error | null) => void) => void
    finish: (callback: (error: Error | null) => void) => void
  }
}
interface SqliteDriver { Database: new (file: string, mode: number, callback: (error: Error | null) => void) => RawDatabase, OPEN_READONLY: number }

const PREFIX = 'database.auto-'
const SUFFIX = '.sqlite'
const DEFAULT_KEEP = 7
const BACKUP_NAME = /^database\.auto-\d{8}-\d{6}\.sqlite$/

const driver = (): SqliteDriver => require('sqlite3') as SqliteDriver
const open = (file: string): Promise<RawDatabase> =>
  new Promise((resolve, reject) => { const db = new (driver().Database)(file, driver().OPEN_READONLY, error => (error ? reject(error) : resolve(db))) })
const all = (db: RawDatabase, sql: string): Promise<Array<Record<string, unknown>>> =>
  new Promise((resolve, reject) => db.all(sql, (error, rows) => (error ? reject(error) : resolve(rows))))
const close = (db: RawDatabase): Promise<void> => new Promise(resolve => db.close(() => resolve()))
const first = (rows: Array<Record<string, unknown>>): unknown => Object.values(rows[0] ?? {})[0]
const stamp = (date: Date): string => date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)

export const backupSettings = (env: NodeJS.ProcessEnv = process.env): { keep: number, intervalMs: number } => {
  const keep = Number(env.SQLITE_BACKUP_KEEP)
  const hours = Number(env.SQLITE_BACKUP_INTERVAL_HOURS)

  return {
    keep: Number.isInteger(keep) && keep >= 1 ? keep : DEFAULT_KEEP,
    intervalMs: (Number.isFinite(hours) && hours >= 0 ? hours : 24) * 60 * 60_000
  }
}

/** Verified automatic backups in `directory`, newest first. */
export function listBackups (directory: string): BackupManifest[] {
  if (!fs.existsSync(directory)) return []

  return fs.readdirSync(directory)
    .filter(name => BACKUP_NAME.test(name) && fs.existsSync(path.join(directory, `${name}.json`)))
    .map(name => JSON.parse(fs.readFileSync(path.join(directory, `${name}.json`), 'utf8')) as BackupManifest)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

async function copy (source: string, destination: string): Promise<void> {
  const db = await open(source)
  try {
    await new Promise<void>((resolve, reject) => {
      const backup = db.backup(destination, error => { if (error) reject(error) })
      backup.step(-1, stepError => backup.finish(finishError => {
        const error = stepError ?? finishError
        if (error) reject(error); else resolve()
      }))
    })
  } finally {
    await close(db)
  }
}

/** Opens the copy and checks it. Throws when it is not a usable database. */
export async function verifyBackup (file: string): Promise<Pick<BackupManifest, 'pages' | 'tables' | 'quickCheck' | 'foreignKeyViolations'>> {
  const db = await open(file)
  try {
    const quickCheck = String(first(await all(db, 'PRAGMA quick_check')))
    if (quickCheck !== 'ok') throw new Error(`quick_check: ${quickCheck}`)

    return {
      quickCheck,
      pages: Number(first(await all(db, 'PRAGMA page_count'))),
      tables: Number(first(await all(db, "SELECT count(*) FROM sqlite_master WHERE type = 'table'"))),
      foreignKeyViolations: (await all(db, 'PRAGMA foreign_key_check')).length
    }
  } finally {
    await close(db)
  }
}

const tableCount = async (file: string): Promise<number> => {
  const db = await open(file)
  try { return Number(first(await all(db, "SELECT count(*) FROM sqlite_master WHERE type = 'table'"))) } finally { await close(db) }
}

/**
 * Copies `source` into `directory`, verifies the copy and rotates old automatic backups.
 * A copy that fails verification is removed and the previous backups are kept untouched.
 */
export async function backupSqlite (source: string, directory: string, options: BackupOptions = {}): Promise<BackupManifest> {
  const started = Date.now()
  const createdAt = (options.now ?? (() => new Date()))()
  fs.mkdirSync(directory, { recursive: true })
  const name = `${PREFIX}${stamp(createdAt)}${SUFFIX}`
  const file = path.join(directory, name)
  const partial = `${file}.partial`
  fs.rmSync(partial, { force: true })
  try {
    await copy(source, partial)
    const checked = await verifyBackup(partial)
    // The copy is a snapshot of the source when the backup started; tables are never dropped by a sale.
    if (checked.tables < await tableCount(source)) throw new Error('la copia tiene menos tablas que el origen')
    // The copy keeps the source's WAL mode, so the read-only check above left empty -wal/-shm side files.
    removeSideFiles(partial)
    fs.renameSync(partial, file)
    const manifest: BackupManifest = { file: name, createdAt: createdAt.toISOString(), bytes: fs.statSync(file).size, ...checked, durationMs: Date.now() - started }
    fs.writeFileSync(`${file}.json`, JSON.stringify(manifest, null, 1))
    rotate(directory, options.keep ?? backupSettings().keep)

    return manifest
  } catch (error) {
    fs.rmSync(partial, { force: true })
    removeSideFiles(partial)
    throw error
  }
}

const removeSideFiles = (file: string): void => { for (const suffix of ['-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true }) }

function rotate (directory: string, keep: number): void {
  for (const old of listBackups(directory).slice(Math.max(1, keep))) {
    fs.rmSync(path.join(directory, old.file), { force: true })
    fs.rmSync(path.join(directory, `${old.file}.json`), { force: true })
  }
}

/** True when there is no verified backup newer than `maxAgeMs`. */
export const backupIsDue = (directory: string, maxAgeMs: number, now: Date = new Date()): boolean => {
  const latest = listBackups(directory)[0]

  return !latest || now.getTime() - new Date(latest.createdAt).getTime() >= maxAgeMs
}

/**
 * Keeps a recent backup without depending on the application staying on: one is taken when the
 * newest is older than the interval (checked at start and then hourly). An interval of 0 disables it.
 */
export function startBackupSchedule (source: string, directory: string, options: { intervalMs?: number, keep?: number, onResult?: (result: BackupManifest | Error) => void } = {}): () => void {
  const intervalMs = options.intervalMs ?? backupSettings().intervalMs
  if (intervalMs <= 0) return () => undefined
  let running = false
  const tick = (): void => {
    if (running || !backupIsDue(directory, intervalMs)) return
    running = true
    backupSqlite(source, directory, { keep: options.keep })
      .then(manifest => options.onResult?.(manifest))
      .catch(error => options.onResult?.(error instanceof Error ? error : new Error(String(error))))
      .finally(() => { running = false })
  }
  const timer = setInterval(tick, Math.min(intervalMs, 60 * 60_000))
  if (typeof timer.unref === 'function') timer.unref()
  tick()

  return () => clearInterval(timer)
}
