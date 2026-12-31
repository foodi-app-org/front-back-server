/** Codes of a write refused for lack of space: SQLite's own and the operating system's. */
const FULL = new Set(['SQLITE_FULL', 'ENOSPC', 'EDQUOT'])

/** Sequelize wraps the driver error in `parent`/`original`; other layers, in `cause`. */
export const isDiskFull = (error: unknown): boolean => {
  let current = error as { code?: unknown, parent?: unknown, original?: unknown, cause?: unknown } | null | undefined

  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    if (FULL.has(String(current.code))) return true
    current = (current.parent ?? current.original ?? current.cause) as typeof current
  }

  return false
}
