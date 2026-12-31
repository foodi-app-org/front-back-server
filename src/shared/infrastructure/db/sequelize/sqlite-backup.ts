import { createHash } from 'crypto'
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
 * Only backups created here (by name) are ever rotated out, and only its own leftovers are removed. Nothing else in the
 * folder is touched.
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
  /** Of the verified file: detects a copy damaged later. Absent in backups made before it was recorded. */
  sha256?: string
  /** Asked for by a person: only the last one of each day is kept, so it never pushes out the daily history. */
  manual?: boolean
}

export interface BackupOptions {
  /** How many verified backups to keep. */
  keep?: number
  manual?: boolean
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
interface SqliteDriver { Database: new (file: string, mode: number, callback: (error: Error | null) => void) => RawDatabase, OPEN_READONLY: number, OPEN_READWRITE: number }

const PREFIX = 'database.auto-'
const SUFFIX = '.sqlite'
const DEFAULT_KEEP = 7
const BACKUP_NAME = /^database\.auto-\d{8}-\d{6}\.sqlite$/
const PARTIAL_NAME = /^database\.auto-\d{8}-\d{6}\.sqlite(\.partial(-journal|-wal|-shm)?|\.json\.partial)$/
/** A copy in progress writes all the time; one untouched for this long belongs to a process that was closed. */
const ABANDONED_AFTER_MS = 60 * 60_000
/** In development the server restarts on every save: copying at once would start, and cut, a full copy each time. */
const FIRST_CHECK_DELAY_MS = 2 * 60_000
const CLOCK_TOLERANCE_MS = 60 * 60_000
/** Copies dated in the future are kept apart: they neither take the place of the real history nor pile up. */
const KEEP_FUTURE = 2

/** Room always left on the drive: it is usually the one where the live database keeps registering sales. */
export const FREE_SPACE_MARGIN_BYTES = 256 * 1024 ** 2

const driver = (): SqliteDriver => require('sqlite3') as SqliteDriver
const open = (file: string, mode = driver().OPEN_READONLY): Promise<RawDatabase> =>
  new Promise((resolve, reject) => { const db = new (driver().Database)(file, mode, error => (error ? reject(error) : resolve(db))) })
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

/** Fails before anything is written: filling the drive would also stop the sales. */
export async function assertFreeSpace (directory: string, bytes: number): Promise<void> {
  // Absent only in Node versions older than the packaged one (22): there the copy itself reports ENOSPC.
  if (typeof fs.promises.statfs !== 'function') return
  const { bavail, bsize } = await fs.promises.statfs(directory)

  if (bavail * bsize < bytes + FREE_SPACE_MARGIN_BYTES) throw Object.assign(new Error(`espacio insuficiente: se necesitan ${bytes + FREE_SPACE_MARGIN_BYTES} bytes y hay ${bavail * bsize}`), { code: 'ENOSPC' })
}

const sizeOf = (file: string): number => { try { return fs.statSync(file).size } catch { return 0 } }

/** The manifest of one backup; null when it is unreadable or describes another file (that copy is not counted). */
function readManifest (directory: string, name: string): BackupManifest | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, `${name}.json`), 'utf8')) as Partial<BackupManifest> | null

    return manifest?.file === name && Number.isFinite(Date.parse(String(manifest.createdAt))) ? manifest as BackupManifest : null
  } catch {
    return null
  }
}

/** Leaves the manifest whole and flushed under a temporary name; the caller renames it. */
async function draftManifest (file: string, manifest: BackupManifest): Promise<string> {
  const draft = `${file}.json.partial`
  const handle = await fs.promises.open(draft, 'w', 0o600)

  try { await handle.writeFile(JSON.stringify(manifest, null, 1)); await handle.sync() } finally { await handle.close() }

  return draft
}

/**
 * Turns a verified `partial` into a backup. If any step fails nothing is left behind; a power cut between both renames
 * leaves a copy without manifest, which `adoptOrphans` recovers.
 */
export async function publishBackup (partial: string, file: string, manifest: BackupManifest): Promise<void> {
  let published = false

  try {
    const draft = await draftManifest(file, manifest)

    await fs.promises.rename(partial, file)
    published = true
    await fs.promises.rename(draft, `${file}.json`)
  } catch (error) {
    for (const leftover of [`${file}.json.partial`, ...(published ? [file] : [])]) await fs.promises.rm(leftover, { force: true }).catch(() => undefined)
    throw error
  }
}

/** Orphans that did not verify: they are kept, and not read again until the next start. */
const rejectedOrphans = new Set<string>()

/**
 * Copies left without a readable manifest by a power cut: the good ones get it back and count again. None is deleted,
 * and one with side files is skipped, as someone may have it open.
 */
export async function adoptOrphans (directory: string): Promise<void> {
  for (const name of fs.readdirSync(directory).filter(entry => BACKUP_NAME.test(entry))) {
    const file = path.join(directory, name)

    if (rejectedOrphans.has(file) || readManifest(directory, name) || sizeOf(`${file}-wal`) > 0 || sizeOf(`${file}-journal`) > 0) continue
    const started = Date.now()

    try {
      const checked = await verifyBackup(file)

      if (checked.tables === 0) throw new Error('sin tablas')
      removeSideFiles(file)
      const [, year, month, day, hour, minute, second] = /auto-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name) ?? []
      const createdAt = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`).toISOString()
      const manifest: BackupManifest = { file: name, createdAt, bytes: fs.statSync(file).size, ...checked, durationMs: Date.now() - started, sha256: await sha256Of(file) }

      await fs.promises.rename(await draftManifest(file, manifest), `${file}.json`)
    } catch {
      rejectedOrphans.add(file)
    }
  }
}

/** Verified automatic backups in `directory`, newest first. One whose size is no longer the verified one is not counted. */
export function listBackups (directory: string): BackupManifest[] {
  if (!fs.existsSync(directory)) return []

  return fs.readdirSync(directory)
    .filter(name => BACKUP_NAME.test(name))
    .map(name => readManifest(directory, name))
    .filter((manifest): manifest is BackupManifest => manifest !== null && sizeOf(path.join(directory, manifest.file)) === manifest.bytes)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Newest verified backup. One dated in the future (the clock was wrong) is skipped: it would hide that no copies are being made. */
export const latestBackup = (directory: string, now: Date = new Date()): BackupManifest | undefined =>
  listBackups(directory).find(backup => Date.parse(backup.createdAt) <= now.getTime() + CLOCK_TOLERANCE_MS)

export async function sha256Of (file: string): Promise<string> {
  const hash = createHash('sha256')

  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer)

  return hash.digest('hex')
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

/**
 * Opens the copy and checks it. Throws when it is not a usable database.
 * Pass a copy, never the live file: it opens for writing because `quick_check` cannot validate FTS5 indexes read-only.
 */
export async function verifyBackup (file: string): Promise<Pick<BackupManifest, 'pages' | 'tables' | 'quickCheck' | 'foreignKeyViolations'>> {
  const db = await open(file, driver().OPEN_READWRITE)

  try {
    const quickCheck = String(first(await all(db, 'PRAGMA quick_check')))

    if (quickCheck !== 'ok') throw new Error(`quick_check: ${quickCheck}`)

    return {
      quickCheck,
      pages: Number(first(await all(db, 'PRAGMA page_count'))),
      tables: Number(first(await all(db, 'SELECT count(*) FROM sqlite_master WHERE type = \'table\''))),
      foreignKeyViolations: (await all(db, 'PRAGMA foreign_key_check')).length
    }
  } finally {
    await close(db)
  }
}

export const tableCount = async (file: string): Promise<number> => {
  const db = await open(file)

  try { return Number(first(await all(db, 'SELECT count(*) FROM sqlite_master WHERE type = \'table\''))) } finally { await close(db) }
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

  removeAbandoned(directory)
  fs.rmSync(partial, { force: true })
  await assertFreeSpace(directory, sizeOf(source) + sizeOf(`${source}-wal`))
  try {
    await copy(source, partial)
    const checked = await verifyBackup(partial)

    // The copy is a snapshot of the source when the backup started; tables are never dropped by a sale.
    if (checked.tables < await tableCount(source)) throw new Error('la copia tiene menos tablas que el origen')
    // The copy keeps the source's WAL mode, so opening it above may leave empty -wal/-shm side files.
    removeSideFiles(partial)
    const sha256 = await sha256Of(partial)
    const manifest: BackupManifest = { file: name, createdAt: createdAt.toISOString(), bytes: fs.statSync(partial).size, ...checked, durationMs: Date.now() - started, sha256, ...(options.manual ? { manual: true } : {}) }

    await publishBackup(partial, file, manifest)
    await adoptOrphans(directory)
    rotate(directory, options.keep ?? backupSettings().keep, createdAt, name)
    assertKept(directory, name)

    return manifest
  } catch (error) {
    fs.rmSync(partial, { force: true })
    removeSideFiles(partial)
    throw error
  }
}

export const removeSideFiles = (file: string): void => { for (const suffix of ['-journal', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true }) }

/** Closing the application mid-copy skips every cleanup above: each cut left a file as big as the database. */
export function removeAbandoned (directory: string): void {
  for (const name of fs.readdirSync(directory).filter(entry => PARTIAL_NAME.test(entry))) {
    const file = path.join(directory, name)

    try {
      if (Date.now() - fs.statSync(file).mtimeMs >= ABANDONED_AFTER_MS) fs.rmSync(file, { force: true })
    } catch { /* Gone or still in use: the next backup tries again. */ }
  }
}

/** `created` is the copy just made: it is never removed, whatever the clock says. */
export function rotate (directory: string, keep: number, now: Date, created: string): void {
  const limit = now.getTime() + CLOCK_TOLERANCE_MS
  const others = listBackups(directory).filter(backup => backup.file !== created)
  const own = listBackups(directory).filter(backup => backup.file === created)
  const manualDays = new Set<string>()
  const history = [...own, ...others.filter(backup => Date.parse(backup.createdAt) <= limit)].filter(backup => {
    if (!backup.manual) return true
    const day = new Date(backup.createdAt).toDateString()

    if (manualDays.has(day)) { removeBackup(directory, backup)

 return false }
    manualDays.add(day)

    return true
  })
  const future = others.filter(backup => Date.parse(backup.createdAt) > limit)

  for (const old of [...history.slice(Math.max(1, keep)), ...future.slice(KEEP_FUTURE)]) removeBackup(directory, old)
}

/** Success is only reported for a copy that is really there. */
export function assertKept (directory: string, name: string): void {
  if (!listBackups(directory).some(backup => backup.file === name)) throw new Error('la copia recién hecha no quedó en la carpeta')
}

function removeBackup (directory: string, old: BackupManifest): void {
  fs.rmSync(path.join(directory, old.file), { force: true })
  fs.rmSync(path.join(directory, `${old.file}.json`), { force: true })
}

/** True when there is no verified backup newer than `maxAgeMs`. */
export const backupIsDue = (directory: string, maxAgeMs: number, now: Date = new Date()): boolean => {
  const latest = latestBackup(directory, now)

  return !latest || now.getTime() - new Date(latest.createdAt).getTime() >= maxAgeMs
}

/**
 * Keeps a recent backup without depending on the application staying on: one is taken when the
 * newest is older than the interval (checked shortly after start and then hourly). An interval of 0 disables it.
 * `onCheck` replaces the copy itself with the caller's (data_backups decides there what is due).
 */
export function startBackupSchedule (source: string, directory: string, options: { intervalMs?: number, keep?: number, onResult?: (result: BackupManifest | Error) => void, onCheck?: () => Promise<void> } = {}): () => void {
  const intervalMs = options.intervalMs ?? backupSettings().intervalMs

  if (intervalMs <= 0) return () => undefined
  let running = false
  const tick = (): void => {
    if (options.onCheck) { options.onCheck().catch(error => options.onResult?.(error instanceof Error ? error : new Error(String(error))))

 return }
    if (running || !backupIsDue(directory, intervalMs)) return
    running = true
    backupSqlite(source, directory, { keep: options.keep })
      .then(manifest => options.onResult?.(manifest))
      .catch(error => options.onResult?.(error instanceof Error ? error : new Error(String(error))))
      .finally(() => { running = false })
  }
  const timer = setInterval(tick, Math.min(intervalMs, 60 * 60_000))

  if (typeof timer.unref === 'function') timer.unref()
  const start = setTimeout(tick, Math.min(intervalMs, FIRST_CHECK_DELAY_MS))

  if (typeof start.unref === 'function') start.unref()

  return () => { clearTimeout(start); clearInterval(timer) }
}
