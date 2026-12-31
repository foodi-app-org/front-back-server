/**
 * The table does not exist yet (tenant with pending migrations): SQLite `no such table`, PostgreSQL 42P01.
 * Anything else (locked database, missing column, lost connection) is a real failure and must not be read as "no rows".
 */
export function isMissingTable (error: unknown): boolean {
  const { message, parent, original } = (error ?? {}) as { message?: unknown, parent?: { code?: unknown }, original?: { code?: unknown } }

  return [parent?.code, original?.code].includes('42P01') || /\bno such table\b/i.test(String(message ?? ''))
}
