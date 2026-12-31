/** A copy older than this (or none at all) is reported to the owner. */
export const STALE_AFTER_MS = 48 * 60 * 60_000

export type BackupErrorCode =
  | 'UNSUPPORTED' | 'IN_PROGRESS' | 'NOT_MAIN_COMPUTER'
  | 'INVALID_PATH' | 'NOT_FOUND' | 'NOT_A_FOLDER' | 'INSIDE_DATA_FOLDER'
  | 'NOT_WRITABLE' | 'NO_SPACE' | 'FILE_TOO_BIG' | 'UNAVAILABLE' | 'DAMAGED' | 'LOCAL_DAMAGED' | 'IMAGES_INCOMPLETE' | 'UNKNOWN'

/** What the owner reads. The raw cause (with paths) only goes to the server log. */
export const BACKUP_ERROR_MESSAGES: Record<BackupErrorCode, string> = {
  UNSUPPORTED: 'Este servidor no guarda los datos en un archivo local: las copias se hacen por fuera de la aplicación.',
  IN_PROGRESS: 'Ya hay una copia en curso. Espera a que termine.',
  NOT_MAIN_COMPUTER: 'Por seguridad, esto solo se puede hacer desde el equipo principal, donde está instalada la aplicación.',
  INVALID_PATH: 'Escribe la ruta completa de la carpeta, por ejemplo E:\\Copias o /Volumes/USB/Copias.',
  NOT_FOUND: 'No encontramos esa carpeta. Revisa que la memoria esté conectada y que la ruta esté bien escrita.',
  NOT_A_FOLDER: 'Esa ruta es un archivo, no una carpeta.',
  INSIDE_DATA_FOLDER: 'Elige una carpeta fuera de los datos de la aplicación: si se dañan, se perdería también la copia.',
  NOT_WRITABLE: 'No tenemos permiso para escribir en la carpeta.',
  NO_SPACE: 'No hay espacio suficiente en el disco. Libera espacio y vuelve a intentarlo.',
  FILE_TOO_BIG: 'La memoria no admite archivos de este tamaño. Formatea la memoria en exFAT (se borra lo que tenga) y vuelve a elegir la carpeta.',
  UNAVAILABLE: 'La carpeta no está disponible. Conecta la memoria o vuelve a elegir la carpeta.',
  DAMAGED: 'La copia no pasó la verificación y se descartó.',
  LOCAL_DAMAGED: 'La copia guardada en este equipo está dañada.',
  IMAGES_INCOMPLETE: 'La base quedó copiada, pero algunas imágenes no.',
  UNKNOWN: 'No se pudo completar la copia. El detalle quedó en el registro del equipo principal.'
}

export class BackupError extends Error {
  constructor (readonly code: BackupErrorCode, options?: { cause?: unknown }) {
    super(BACKUP_ERROR_MESSAGES[code], options)
    this.name = 'BackupError'
  }
}

const ERRNO: Readonly<Record<string, BackupErrorCode>> = {
  EFBIG: 'FILE_TOO_BIG', ENOSPC: 'NO_SPACE', EDQUOT: 'NO_SPACE', SQLITE_FULL: 'NO_SPACE',
  EACCES: 'NOT_WRITABLE', EPERM: 'NOT_WRITABLE', EROFS: 'NOT_WRITABLE', SQLITE_READONLY: 'NOT_WRITABLE',
  ENOENT: 'UNAVAILABLE', ENODEV: 'UNAVAILABLE', ENXIO: 'UNAVAILABLE', ENOTDIR: 'UNAVAILABLE', EHOSTDOWN: 'UNAVAILABLE', ENOTCONN: 'UNAVAILABLE',
  SQLITE_CORRUPT: 'DAMAGED', SQLITE_NOTADB: 'DAMAGED'
}

export const backupErrorCode = (error: unknown): BackupErrorCode => {
  if (error instanceof BackupError) return error.code
  if (error instanceof Error && error.message.startsWith('quick_check:')) return 'DAMAGED'

  return ERRNO[String((error as NodeJS.ErrnoException | null)?.code)] ?? 'UNKNOWN'
}

export interface BackupAttempt { at: string, error: BackupErrorCode | null }
export interface VerifiedCopy { file: string, createdAt: string, bytes: number }

export interface ExternalFolderState {
  /** Folder chosen by the owner; copies go in a subfolder of this installation. */
  path: string
  configuredAt: string
  configuredBy: string
  /** Same disk as the data: only useful when that folder is synchronised elsewhere. */
  sameDisk: boolean
  lastAttempt: BackupAttempt | null
  lastVerified: VerifiedCopy | null
}

/** Kept next to the copies, not in the database: the database is what may be lost. */
export interface BackupState {
  version: 1
  /** Separates the copies of this installation from those of another computer in the same folder. */
  installationId: string
  createdAt: string
  lastAttempt: BackupAttempt | null
  lastVerified: VerifiedCopy | null
  external: ExternalFolderState | null
}

export interface BackupStateStore {
  read: () => BackupState
  update: (change: (state: BackupState) => BackupState) => BackupState
}

export type BackupAlert = 'NONE' | 'LOW_SPACE' | 'FAILED' | 'STALE' | 'EXTERNAL_FAILED' | 'NO_EXTERNAL' | 'SAME_DISK'

const LOW_SPACE_BYTES = 2 * 1024 ** 3

/** Warns while there is still time: a full drive also stops the sales. `freeBytes` is null when it cannot be read. */
export const isLowSpace = (freeBytes: number | null, databaseBytes: number): boolean =>
  freeBytes !== null && freeBytes < Math.max(LOW_SPACE_BYTES, databaseBytes * 2)

const older = (at: string, now: Date): boolean => now.getTime() - Date.parse(at) > STALE_AFTER_MS

/** The most serious thing the owner should know; `latest` is the newest verified copy that still exists. */
export const backupAlert = (state: BackupState, latest: { createdAt: string } | undefined, now: Date, lowSpace = false): BackupAlert => {
  if (lowSpace) return 'LOW_SPACE'
  if (state.lastAttempt?.error) return 'FAILED'
  if (older(latest?.createdAt ?? state.createdAt, now)) return 'STALE'
  if (!state.external) return 'NO_EXTERNAL'
  if (state.external.lastAttempt?.error || older(state.external.lastVerified?.createdAt ?? state.external.configuredAt, now)) return 'EXTERNAL_FAILED'
  if (state.external.sameDisk) return 'SAME_DISK'

  return 'NONE'
}
