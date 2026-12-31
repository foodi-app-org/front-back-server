import { createHash, randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

import {
  adoptOrphans, assertFreeSpace, assertKept, type BackupManifest, listBackups, publishBackup, removeAbandoned, removeSideFiles, rotate, sha256Of, verifyBackup
} from '../../../shared/infrastructure/db/sequelize/sqlite-backup'
import { BackupError } from '../domain/data-backup'

export const IMAGES_FOLDER = 'imagenes'
const MAX_PATH = 1024
const IMAGE_NAME = /^[^.].*\.(?:jpe?g|png|webp|gif|svg)$/i
/** Only our own unfinished images: `<name>.<8 hex>.parcial`. */
const IMAGE_PARTIAL = /\.[0-9a-f]{8}\.parcial$/

/** Subfolder of this installation inside the chosen folder: nothing outside it is ever written, listed or deleted. */
export const ownFolder = (folder: string, installationId: string): string => path.join(folder, `copias-seguridad-${installationId.slice(0, 8)}`)

const isAbsolutePath = (value: string, platform: NodeJS.Platform): boolean =>
  // Windows: drive or network share. `\folder` depends on the current drive and `\\?\`, `\\.\` reach devices.
  platform === 'win32' ? /^(?:[a-z]:[\\/]|\\\\[^\\/?.])/i.test(value) : path.posix.isAbsolute(value)
/** True when `folder` is `data` or hangs from it, by identity on disk (letter case, links and mounts do not hide it). */
const isInside = async (folder: string, data: string): Promise<boolean> => {
  const target = await fs.promises.stat(data, { bigint: true })

  for (let current = folder; ; current = path.dirname(current)) {
    const info = await fs.promises.stat(current, { bigint: true })

    if (current === data || (info.ino !== 0n && info.ino === target.ino && info.dev === target.dev)) return true
    if (path.dirname(current) === current) return false
  }
}

/** Checks a folder typed or picked by the owner and prepares this installation's subfolder. */
export async function prepareExternalFolder (raw: string, dataDirectory: string, installationId: string, platform: NodeJS.Platform = process.platform): Promise<{ path: string, sameDisk: boolean }> {
  const typed = raw.trim()

  // eslint-disable-next-line no-control-regex
  if (!typed || typed.length > MAX_PATH || /[\u0000-\u001f]/.test(typed) || !isAbsolutePath(typed, platform)) throw new BackupError('INVALID_PATH')
  let folder: string

  try { folder = await fs.promises.realpath(typed) } catch (cause) { throw new BackupError('NOT_FOUND', { cause }) }
  const info = await fs.promises.stat(folder)

  if (!info.isDirectory()) throw new BackupError('NOT_A_FOLDER')
  const data = await fs.promises.realpath(dataDirectory)

  if (await isInside(folder, data)) throw new BackupError('INSIDE_DATA_FOLDER')
  const own = ownFolder(folder, installationId)

  try {
    await fs.promises.mkdir(own, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    await assertOwnFolder(own)
    const probe = path.join(own, `.prueba-${randomBytes(4).toString('hex')}`)

    await fs.promises.writeFile(probe, '', { flag: 'wx' })
    await fs.promises.rm(probe, { force: true })
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOSPC') throw new BackupError('NO_SPACE', { cause })
    throw cause instanceof BackupError ? cause : new BackupError('NOT_WRITABLE', { cause })
  }

  return { path: folder, sameDisk: info.dev === (await fs.promises.stat(data)).dev }
}

/**
 * The subfolder must already exist: it is only created when the folder is chosen. If the drive is out, its mount point
 * may still be an empty folder of this computer, and copying there would claim an external copy that does not exist.
 */
async function assertOwnFolder (own: string): Promise<void> {
  const info = await fs.promises.lstat(own).catch((cause: unknown) => { throw new BackupError('UNAVAILABLE', { cause }) })

  if (!info.isDirectory()) throw new BackupError('UNAVAILABLE')
}

/** Copies through a new temporary file, flushes it and reads it back. Returns the hash of what was read. */
async function copyVerified (source: string, partial: string): Promise<string> {
  const hash = createHash('sha256')
  const tap = new Transform({ transform (chunk: Buffer, _encoding, done) { hash.update(chunk); done(null, chunk) } })

  // `wx`: never follows a link nor writes over a file that is already there.
  await pipeline(fs.createReadStream(source), tap, fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 }))
  const handle = await fs.promises.open(partial, 'r+')

  try { await handle.sync() } finally { await handle.close() }
  const expected = hash.digest('hex')

  if (await sha256Of(partial) !== expected) throw new BackupError('DAMAGED')

  return expected
}

/** Leaves `manifest` in this installation's subfolder and rotates only the copies made here. */
export async function copyBackupTo (own: string, localDirectory: string, manifest: BackupManifest, keep: number): Promise<void> {
  await assertOwnFolder(own)
  removeAbandoned(own)
  const file = path.join(own, manifest.file)
  const existing = listBackups(own).find(backup => backup.file === manifest.file)

  // Already there only if what is on the drive still reads the same.
  if (!existing?.sha256 || await sha256Of(file) !== existing.sha256) {
    const partial = `${file}.partial`

    await fs.promises.rm(partial, { force: true })
    await assertFreeSpace(own, manifest.bytes)
    try {
      const sha256 = await copyVerified(path.join(localDirectory, manifest.file), partial)
        .catch((error: NodeJS.ErrnoException) => { throw error.code === 'ENOENT' && error.path?.startsWith(localDirectory) ? new BackupError('LOCAL_DAMAGED', { cause: error }) : error })

      if (manifest.sha256 && manifest.sha256 !== sha256) throw new BackupError('LOCAL_DAMAGED')
      if (!manifest.sha256) await verifyBackup(partial).catch((cause: unknown) => { throw new BackupError('LOCAL_DAMAGED', { cause }) })
      removeSideFiles(partial)
      await publishBackup(partial, file, { ...manifest, sha256 })
    } catch (error) {
      await fs.promises.rm(partial, { force: true }).catch(() => undefined)
      throw error
    }
  }
  await adoptOrphans(own)
  rotate(own, keep, new Date(manifest.createdAt), manifest.file)
  assertKept(own, manifest.file)
}

/**
 * Uploaded images (they live next to the database, not in it). Only new or changed ones are copied and none is removed:
 * an older database copy may still need them. Returns how many could not be copied.
 */
export async function copyImagesTo (own: string, dataDirectory: string): Promise<number> {
  await assertOwnFolder(own)
  const target = path.join(own, IMAGES_FOLDER)

  await fs.promises.mkdir(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  await assertOwnFolder(target)
  for (const name of (await fs.promises.readdir(target)).filter(entry => IMAGE_PARTIAL.test(entry))) await fs.promises.rm(path.join(target, name), { force: true })
  const entries = await fs.promises.readdir(dataDirectory, { withFileTypes: true })
  let failed = 0

  for (const entry of entries) {
    if (!entry.isFile() || !IMAGE_NAME.test(entry.name)) continue
    const source = path.join(dataDirectory, entry.name)
    const file = path.join(target, entry.name)
    const partial = `${file}.${randomBytes(4).toString('hex')}.parcial`

    try {
      const info = await fs.promises.stat(source)
      const copied = await fs.promises.stat(file).catch(() => null)

      // FAT drives keep modification times in steps of two seconds.
      if (copied?.size === info.size && Math.abs(copied.mtimeMs - info.mtimeMs) <= 2_000) continue
      await assertFreeSpace(target, info.size)
      await copyVerified(source, partial)
      await fs.promises.utimes(partial, info.atime, info.mtime)
      await fs.promises.rename(partial, file)
    } catch (error) {
      await fs.promises.rm(partial, { force: true }).catch(() => undefined)
      // Deleted by the user while copying: there is nothing left to copy.
      if (!fs.existsSync(source)) continue
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error
      failed++
    }
  }

  return failed
}
