import type { FloorLayout } from '../domain/floor-layout'
import type { TableEventType, TableSession, TableSessionItem, SessionExtra } from '../domain/table-session'

/** A store table as the floor needs it (catalog data). */
export interface FloorTableRow {
  tableId: string
  tableName: string
  seats: number | null
  section: string | null
  tableState: number
  /** Saved floor-plan arrangement (null = automatic layout). */
  layout: FloorLayout | null
}

export interface SessionEventRecord {
  eventId: string
  idStore: string
  sessionId: string
  tableId: string
  type: TableEventType
  actorId: string
  version: number
  requestKey: string | null
  payload: Record<string, unknown>
  occurredAt: string
}

/**
 * Transaction-scoped persistence of table sessions. Implementations must take a
 * row lock in `lockSession` (Postgres: UPDATE…; SQLite: IMMEDIATE transactions
 * already serialize writers) so check-then-write is race free.
 */
export interface SessionTx {
  findTable(tableId: string): Promise<FloorTableRow | null>
  listTables(): Promise<FloorTableRow[]>
  lockSession(sessionId: string): Promise<TableSession | null>
  findSession(sessionId: string): Promise<TableSession | null>
  findActiveByTable(tableId: string): Promise<TableSession | null>
  listActiveSessions(): Promise<TableSession[]>
  listHistory(tableId: string | null, limit: number): Promise<TableSession[]>
  /** Must surface a unique violation (second active session on the same table) as an error. */
  insertSession(session: TableSession): Promise<void>
  updateSession(session: TableSession): Promise<void>
  listItems(sessionIds: readonly string[]): Promise<TableSessionItem[]>
  insertItems(items: readonly TableSessionItem[]): Promise<void>
  voidItem(itemId: string, sessionId: string, by: string, at: string, reason: string): Promise<void>
  updateItemPrice(itemId: string, sessionId: string, unitPriceMinor: string, lineTotalMinor: string, extras: SessionExtra[]): Promise<void>
  /** Inventory (same transaction): lock the lines' units — BEFORE the tab, like the sale does. */
  lockUnits(lines: ReadonlyArray<{ pId: string; quantity: number; extras: ReadonlyArray<{ exPid: string; quantity: number }> }>): Promise<void>
  /** Inventory (same transaction): commit units of new order lines; throws when not available. */
  reserveItems(input: { sessionId: string; tableId: string; actorId: string; items: ReadonlyArray<{ itemId: string; pId: string; quantity: number; extras: ReadonlyArray<{ exPid: string; quantity: number }> }> }): Promise<void>
  releaseItems(itemIds: readonly string[]): Promise<void>
  releaseSession(sessionId: string): Promise<void>
  moveSession(sessionId: string, tableId: string): Promise<void>
  consumeSession(sessionId: string): Promise<void>
  findEventByRequestKey(requestKey: string): Promise<SessionEventRecord | null>
  insertEvent(event: SessionEventRecord): Promise<void>
}

export interface SessionRepository {
  transaction<T>(work: (tx: SessionTx) => Promise<T>): Promise<T>
  read<T>(work: (tx: SessionTx) => Promise<T>): Promise<T>
}

/** Current catalog prices (read before the write transaction; re-checked when the tab is settled). */
export interface SessionCatalog {
  product(pId: string): Promise<{ pId: string; name: string; unitPriceMinor: string } | null>
  extras(pId: string, selections: readonly { exPid: string; quantity: number }[]): Promise<SessionExtra[]>
}

export interface TableActivityEvent {
  eventId: string
  eventType: TableEventType
  storeId: string
  tableId: string
  sessionId: string | null
  saleId: string | null
  version: number | null
  occurredAt: string
  actorId: string
}

/** Called only after commit; must never throw. */
export interface TableActivityPublisher {
  publish(event: TableActivityEvent): void
}

export interface SessionActor { id: string; storeId: string }
