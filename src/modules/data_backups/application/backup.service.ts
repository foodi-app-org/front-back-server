import {
  type BackupAlert, backupAlert,
BackupError, type BackupErrorCode, backupErrorCode, type BackupState, type BackupStateStore, isLowSpace, type VerifiedCopy
} from '../domain/data-backup'

export interface LocalCopy extends VerifiedCopy { sha256?: string }

/** What the service needs from the disk; the adapters are wired in main. */
export interface BackupFiles<Copy extends LocalCopy> {
  databaseBytes: () => number
  /** Free space on the drive of the live database; null when it cannot be read. */
  freeBytes: () => number | null
  list: () => Copy[]
  latest: (now: Date) => Copy | undefined
  /** The database gained tables after this copy: a store was created, and the copy does not have it. */
  hasNewTables: (copy: Copy) => Promise<boolean>
  copyDatabase: (options: { manual: boolean, now: Date }) => Promise<Copy>
  prepareFolder: (raw: string, installationId: string) => Promise<{ path: string, sameDisk: boolean }>
  copyToFolder: (folder: string, installationId: string, copy: Copy) => Promise<void>
  /** Uploaded images; returns how many could not be copied. */
  copyImages: (folder: string, installationId: string) => Promise<number>
}

export interface BackupServiceDeps<Copy extends LocalCopy> {
  files: BackupFiles<Copy>
  state: BackupStateStore
  /** 0 disables the automatic copies. */
  intervalMs: number
  now?: () => Date
  log?: (message: string) => void
}

export interface BackupOverview {
  running: boolean
  alert: BackupAlert
  state: BackupState
  latest: VerifiedCopy | undefined
  copies: number
  freeBytes: number | null
}

const DAY_MS = 24 * 60 * 60_000
/** Above this size an extra copy costs too much disk: the daily one is enough. */
const EXTRA_COPY_MAX_BYTES = 256 * 1024 ** 2
const reference = ({ file, createdAt, bytes }: VerifiedCopy): VerifiedCopy => ({ file, createdAt, bytes })

/** One copy at a time per server (sqlite-instance-lock.ts allows a single server per database). */
export class BackupService<Copy extends LocalCopy = LocalCopy> {
  private running: Promise<void> | null = null

  constructor (private readonly deps: BackupServiceDeps<Copy>) {}

  overview (): BackupOverview {
    const now = this.now()
    const state = this.deps.state.read()
    const latest = this.deps.files.latest(now)
    const freeBytes = this.deps.files.freeBytes()
    const alert = backupAlert(state, latest, now, isLowSpace(freeBytes, this.deps.files.databaseBytes()))

    return { running: this.running !== null, alert, state, latest: latest && reference(latest), copies: this.deps.files.list().length, freeBytes }
  }

  /** Before the migrations touch the file, also with the automatic copies disabled. A large database, or a slow external drive, must not delay the first sale. */
  async beforeStart (maxBytes: number): Promise<void> {
    const bytes = this.deps.files.databaseBytes()

    if (bytes <= 0 || bytes > maxBytes || !this.localIsDue(DAY_MS)) return
    await this.exclusive(async () => { await this.copyLocal(false) })
  }

  /** Periodic check: a due local copy, and the external one whenever it is behind (the drive may have been out). */
  async check (): Promise<void> {
    if (this.running) return
    const local = this.localIsDue() || await this.missesNewStore()

    // Another copy may have started while the tables were counted.
    if (this.running || (!local && !this.externalIsBehind())) return
    await this.exclusive(async () => {
      if (local) await this.copyLocal(false)
      await this.copyExternal()
    })
  }

  /** Starts a copy and returns at once; its result is read from `overview`. */
  copyNow (): void {
    if (this.running) throw new BackupError('IN_PROGRESS')
    this.inBackground(async () => {
      if (await this.copyLocal(true)) await this.copyExternal()
    })
  }

  async setFolder (raw: string, actorId: string): Promise<void> {
    if (this.running) throw new BackupError('IN_PROGRESS')
    let failure: unknown

    // Exclusive too while it validates: two requests cannot interleave, and no copy reads a half-made choice.
    await this.exclusive(async () => {
      try {
        const folder = await this.deps.files.prepareFolder(raw, this.deps.state.read().installationId)

        this.deps.state.update(state => ({
          ...state,
          external: { ...folder, configuredAt: this.now().toISOString(), configuredBy: actorId, lastAttempt: null, lastVerified: null }
        }))
        this.deps.log?.(`External backup folder set by user ${actorId}`)
      } catch (error) { failure = error }
    })
    if (failure) {
      this.report('External backup folder rejected', failure)
      throw failure instanceof BackupError ? failure : new BackupError(backupErrorCode(failure), { cause: failure })
    }
    this.inBackground(async () => {
      // A fresh one: the last daily copy may be a day old. If it fails, the previous one still goes out.
      await this.copyLocal(true)
      await this.copyExternal()
    })
  }

  /** Stops copying there. What was already copied stays. */
  clearFolder (actorId: string): void {
    this.deps.state.update(state => ({ ...state, external: null }))
    this.deps.log?.(`External backup folder removed by user ${actorId}`)
  }

  /** Resolves when nothing is being copied. */
  async idle (): Promise<void> { await this.running }

  private now (): Date { return (this.deps.now ?? (() => new Date()))() }

  private localIsDue (intervalMs = this.deps.intervalMs): boolean {
    if (intervalMs <= 0) return false
    const latest = this.deps.files.latest(this.now())

    return !latest || this.now().getTime() - Date.parse(latest.createdAt) >= intervalMs
  }

  /** On a new installation the first copy precedes the store: without this, its first day would have no backup. */
  private async missesNewStore (): Promise<boolean> {
    if (this.deps.intervalMs <= 0 || this.deps.files.databaseBytes() > EXTRA_COPY_MAX_BYTES) return false
    const latest = this.deps.files.latest(this.now())

    try {
      return latest !== undefined && await this.deps.files.hasNewTables(latest)
    } catch (error) {
      this.report('Backup tables not compared', error)

      return false
    }
  }

  private externalIsBehind (): boolean {
    const { external } = this.deps.state.read()

    return external !== null && (external.lastAttempt === null || external.lastAttempt.error !== null ||
      external.lastVerified?.file !== this.deps.files.latest(this.now())?.file)
  }

  private async exclusive (work: () => Promise<void>): Promise<void> {
    if (this.running) throw new BackupError('IN_PROGRESS')
    const run = work().finally(() => { this.running = null })

    this.running = run
    await run
  }

  private inBackground (work: () => Promise<void>): void {
    this.exclusive(work).catch((error: unknown) => { this.report('Backup failed', error) })
  }

  private report (label: string, error: unknown): BackupErrorCode {
    const cause = error instanceof BackupError && error.cause instanceof Error ? error.cause : error
    const code = backupErrorCode(error)

    this.deps.log?.(`${label} (${code}): ${cause instanceof Error ? cause.message : String(cause)}`)

    return code
  }

  private async copyLocal (manual: boolean): Promise<boolean> {
    const now = this.now()

    try {
      const copy = await this.deps.files.copyDatabase({ manual, now })

      this.deps.state.update(state => ({ ...state, lastAttempt: { at: now.toISOString(), error: null }, lastVerified: reference(copy) }))
      this.deps.log?.(`SQLite backup ${copy.file} (${copy.bytes} bytes)`)

      return true
    } catch (error) {
      const code = this.report('SQLite backup failed', error)

      this.deps.state.update(state => ({ ...state, lastAttempt: { at: now.toISOString(), error: code } }))

      return false
    }
  }

  /** Never throws: an absent drive must not affect the local copy. */
  private async copyExternal (retried = false): Promise<void> {
    const { external, installationId } = this.deps.state.read()
    const copy = this.deps.files.latest(this.now())

    if (!external || !copy) return
    const at = this.now().toISOString()
    let verified: VerifiedCopy | null = null
    let error: BackupErrorCode | null = null

    try {
      await this.deps.files.copyToFolder(external.path, installationId, copy)
      verified = reference(copy)
      const missing = await this.deps.files.copyImages(external.path, installationId)

      if (missing > 0) throw new BackupError('IMAGES_INCOMPLETE')
    } catch (cause) {
      error = this.report('External backup failed', cause)
      // The copy on this computer was damaged after being verified: a new one is made right away.
      if (error === 'LOCAL_DAMAGED' && !retried && await this.copyLocal(false)) { await this.copyExternal(true)

 return }
    }
    // The owner may have removed or changed the folder meanwhile: its result no longer belongs to the current one.
    this.deps.state.update(state => state.external?.path !== external.path || state.external.configuredAt !== external.configuredAt
      ? state
      : { ...state, external: { ...state.external, lastAttempt: { at, error }, lastVerified: verified ?? state.external.lastVerified } })
  }
}
