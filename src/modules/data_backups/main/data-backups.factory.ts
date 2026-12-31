import fs from 'fs'
import path from 'path'

import { sqliteFiles } from '../../../shared/infrastructure/db/sequelize/sequelize.connect'
import {
 type BackupManifest, backupSettings, backupSqlite, latestBackup, listBackups, tableCount
} from '../../../shared/infrastructure/db/sequelize/sqlite-backup'
import { LogInfo } from '../../../shared/utils/logger.utils'
import { BackupService } from '../application/backup.service'
import { FileBackupStateStore } from '../infrastructure/backup-state.store'
import {
 copyBackupTo, copyImagesTo, ownFolder, prepareExternalFolder
} from '../infrastructure/external-folder'

export interface DataBackupsOptions { keep?: number, intervalMs?: number, now?: () => Date, log?: (message: string) => void }

export const createDataBackups = ({ database, backups }: { database: string, backups: string }, options: DataBackupsOptions = {}): BackupService<BackupManifest> => {
  const settings = backupSettings()
  const keep = options.keep ?? settings.keep
  const log = options.log ?? (message => { LogInfo(message) })
  // Images are stored next to the database (uploaded-image.ts).
  const data = path.dirname(database)

  return new BackupService<BackupManifest>({
    intervalMs: options.intervalMs ?? settings.intervalMs,
    now: options.now,
    log,
    state: new FileBackupStateStore(backups, options.now, error => { log(`Backup state not saved: ${error instanceof Error ? error.message : String(error)}`) }),
    files: {
      databaseBytes: () => fs.existsSync(database) ? fs.statSync(database).size : 0,
      freeBytes: () => {
        try {
          const { bavail, bsize } = fs.statfsSync(data)

          return bavail * bsize
        } catch { return null }
      },
      list: () => listBackups(backups),
      latest: now => latestBackup(backups, now),
      hasNewTables: async copy => await tableCount(database) > copy.tables,
      copyDatabase: async ({ manual, now }) => await backupSqlite(database, backups, { keep, manual, now: () => now }),
      prepareFolder: async (raw, installationId) => await prepareExternalFolder(raw, data, installationId),
      copyToFolder: async (folder, installationId, copy) => { await copyBackupTo(ownFolder(folder, installationId), backups, copy, keep) },
      copyImages: async (folder, installationId) => await copyImagesTo(ownFolder(folder, installationId), data)
    }
  })
}

let instance: BackupService<BackupManifest> | null = null

/** Single instance per process: it holds the «one copy at a time» rule. Null when the database is not a local file. */
export const dataBackups = (): BackupService<BackupManifest> | null => {
  const files = sqliteFiles()

  if (!files) return null
  instance ??= createDataBackups(files)

  return instance
}

/** Folder with the automatic copies, for the main computer's screen. */
export const localBackupsFolder = (): string | null => sqliteFiles()?.backups ?? null
