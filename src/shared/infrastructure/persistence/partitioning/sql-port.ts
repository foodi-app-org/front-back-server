/**
 * The SQL access the partitioning infrastructure needs: bound to one tenant and, when the caller
 * is inside a transaction, to that transaction. Structurally the same port the cash, refund and
 * accounting repositories already use, so a partition is created and registered in the very
 * transaction that needs it.
 */
export interface SqlPort {
  query<T = Record<string, unknown>> (sql: string, params?: Record<string, unknown>): Promise<T[]>
  exec (sql: string, params?: Record<string, unknown>): Promise<void>
  /** Quoted physical name of a tenant table, for the dialect in use. */
  table (name: string): string
  /** SQL dialect behind the port; templates use it for the few types that differ. Defaults to sqlite. */
  dialect?: 'sqlite' | 'postgres'
}
