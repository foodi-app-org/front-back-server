import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'

import type { BackupState, BackupStateStore } from '../domain/data-backup'

export const STATE_FILE = 'estado-copias.json'

const isState = (value: unknown): value is BackupState => {
  const state = value as Partial<BackupState> | null

  return state?.version === 1 && typeof state.installationId === 'string' && /^[0-9a-f-]{36}$/.test(state.installationId) &&
    Number.isFinite(Date.parse(String(state.createdAt))) && (state.external === null || typeof state.external?.path === 'string')
}

/** One JSON file, replaced whole (temporary + rename): a power cut leaves the previous state, never half of the new one. */
export class FileBackupStateStore implements BackupStateStore {
  private state: BackupState | null = null

  constructor (private readonly directory: string, private readonly now: () => Date = () => new Date(), private readonly onError: (error: unknown) => void = () => undefined) {}

  read (): BackupState {
    this.state ??= this.load() ?? { version: 1, installationId: randomUUID(), createdAt: this.now().toISOString(), lastAttempt: null, lastVerified: null, external: null }

    return this.state
  }

  /** With the disk full the change stays in memory, so the owner still sees why the copy failed. */
  update (change: (state: BackupState) => BackupState): BackupState {
    this.state = change(this.read())
    try { this.save(this.state) } catch (error) { this.onError(error) }

    return this.state
  }

  private get file (): string { return path.join(this.directory, STATE_FILE) }

  private load (): BackupState | null {
    let raw: string

    try { raw = fs.readFileSync(this.file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error // Unreadable now is not absent: starting over would forget the chosen folder.
    }
    try {
      const value: unknown = JSON.parse(raw)

      return isState(value) ? value : null
    } catch {
      return null
    }
  }

  private save (state: BackupState): void {
    fs.mkdirSync(this.directory, { recursive: true })
    const draft = `${this.file}.tmp`
    const handle = fs.openSync(draft, 'w', 0o600)

    try { fs.writeSync(handle, JSON.stringify(state, null, 1)); fs.fsyncSync(handle) } finally { fs.closeSync(handle) }
    fs.renameSync(draft, this.file)
  }
}
