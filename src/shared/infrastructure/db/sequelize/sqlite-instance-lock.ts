import fs from 'fs'

/**
 * One server per SQLite file. On 2026-12-08 a server left behind by a restart kept a read open on
 * the database for hours while the new one registered sales: the WAL could not be reset and grew
 * to 97 GB. A second server on the same file is refused while the first one is alive; a lock left
 * by a process that no longer exists is taken over.
 *
 * The lock is `<database>.server.lock` with the owner's pid; it is released on exit.
 */
export interface InstanceLockResult {
  acquired: boolean
  /** The live owner when not acquired. */
  owner?: { pid: number, startedAt: string }
  /** A stale lock of a dead process that was taken over. */
  replaced?: { pid: number, startedAt: string }
}

const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    // EPERM: it exists but belongs to someone else (still alive).
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const instanceLockPath = (database: string): string => `${database}.server.lock`

export function acquireInstanceLock (database: string, pid = process.pid, isAlive: (pid: number) => boolean = alive): InstanceLockResult {
  const file = instanceLockPath(database)
  const mine = JSON.stringify({ pid, startedAt: new Date().toISOString() })

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' })

      return { acquired: true }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    let owner: { pid: number, startedAt: string } | undefined

    try { owner = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { owner = undefined }
    if (owner && owner.pid !== pid && isAlive(owner.pid)) return { acquired: false, owner }
    // Stale (dead owner, unreadable or our own pid): replace it atomically and retry.
    fs.rmSync(file, { force: true })
    if (owner && attempt === 0) {
      const result = acquireInstanceLock(database, pid, isAlive)

      return result.acquired ? { ...result, replaced: owner } : result
    }
  }

  return { acquired: false }
}

/** Removes the lock only if it is still ours. */
export function releaseInstanceLock (database: string, pid = process.pid): void {
  const file = instanceLockPath(database)

  try {
    const owner = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid: number }

    if (owner.pid === pid) fs.rmSync(file, { force: true })
  } catch {
    // Missing or unreadable: nothing of ours to release.
  }
}
