import type { FloorLayout } from '../domain/floor-layout'
import type {
 SessionExtra,TableEventType, TableSession, TableSessionItem
} from '../domain/table-session'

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

/** A table joined to a tab ("unificar mesas"); the tab's own table is table_sessions.tableId. */
export interface TableLink {
  linkId: string
  sessionId: string
  tableId: string
  linkedBy: string
  linkedAt: string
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
  /** Row lock on the table (serializes open/transfer with deactivation). */
  lockTable(tableId: string): Promise<void>
  listTables(): Promise<FloorTableRow[]>
  /** Row lock on a client; false when it does not exist or was deleted. */
  lockClient(clientId: string): Promise<boolean>
  lockSession(sessionId: string): Promise<TableSession | null>
  findSession(sessionId: string): Promise<TableSession | null>
  /** The customer is paying this tab with a store QR: it must not change until the charge ends. */
  isBeingCharged(sessionId: string): Promise<boolean>
  findActiveByTable(tableId: string): Promise<TableSession | null>
  listActiveSessions(): Promise<TableSession[]>
  /** Closed tabs, newest first. With `handler`, only the ones that person handles (handlesTab rule, in SQL so LIMIT applies after it). */
  listHistory(tableId: string | null, limit: number, handler?: string | null): Promise<TableSession[]>
  /** Must surface a unique violation (second active session on the same table) as an error. */
  insertSession(session: TableSession): Promise<void>
  updateSession(session: TableSession): Promise<void>
  listItems(sessionIds: readonly string[]): Promise<TableSessionItem[]>
  insertItems(items: readonly TableSessionItem[]): Promise<void>
  voidItem(itemId: string, sessionId: string, by: string, at: string, reason: string): Promise<void>
  updateItemPrice(itemId: string, sessionId: string, unitPriceMinor: string, lineTotalMinor: string, extras: SessionExtra[], taxKey?: string | null): Promise<void>
  /** Inventory (same transaction): lock the lines' units — BEFORE the tab, like the sale does. */
  lockUnits(lines: ReadonlyArray<{ pId: string; quantity: number; extras: ReadonlyArray<{ exPid: string; quantity: number }> }>): Promise<void>
  /** Inventory (same transaction): commit units of new order lines; throws when not available. */
  reserveItems(input: { sessionId: string; tableId: string; actorId: string; items: ReadonlyArray<{ itemId: string; pId: string; quantity: number; stockOrigin?: string | null; extras: ReadonlyArray<{ exPid: string; quantity: number }> }> }): Promise<void>
  releaseItems(itemIds: readonly string[]): Promise<void>
  releaseSession(sessionId: string): Promise<void>
  moveSession(sessionId: string, tableId: string): Promise<void>
  /** Commitments changed handler (not quantities): notify open locators via the inventory outbox. */
  touchSession(sessionId: string): Promise<void>
  consumeSession(sessionId: string): Promise<void>
  /** Active link of a table (the group it belongs to), if any. */
  findActiveLink(tableId: string): Promise<TableLink | null>
  /** Active links of these tabs. */
  listLinks(sessionIds: readonly string[]): Promise<TableLink[]>
  /** False when the tenant lacks the links table (its migration failed): joining tables is unavailable. */
  linksAvailable(): Promise<boolean>
  /** Must surface a unique violation (table already in an active group) as an error. */
  insertLink(link: TableLink): Promise<void>
  /** Ends the active links of a tab (all) or of one table of it. */
  closeLinks(sessionId: string, at: string, tableId?: string): Promise<void>
  /** Re-points active links of `fromSessionId` to `toSessionId` (merged tab: its tables follow). */
  moveLinks(fromSessionId: string, toSessionId: string): Promise<void>
  /** Moves lines to another tab, with their new order numbers (old → new). */
  moveItems(itemIds: readonly string[], fromSessionId: string, toSessionId: string, orderMap: ReadonlyMap<number, number>): Promise<void>
  /** Inventory (same transaction): re-points the lines' reservations to another tab/table; no release, no new reservation. */
  moveReservations(itemIds: readonly string[], fromSessionId: string, toSessionId: string, toTableId: string): Promise<void>
  findEventByRequestKey(requestKey: string): Promise<SessionEventRecord | null>
  insertEvent(event: SessionEventRecord): Promise<void>
}

export interface SessionRepository {
  transaction<T>(work: (tx: SessionTx) => Promise<T>): Promise<T>
  read<T>(work: (tx: SessionTx) => Promise<T>): Promise<T>
}

/** Current catalog prices (read before the write transaction; re-checked when the tab is settled). */
export interface SessionCatalog {
  product(pId: string): Promise<{ pId: string; name: string; unitPriceMinor: string; taxKey?: string | null } | null>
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

/**
 * `scope` (visibility policy, shared/authorization/visibility-scope): OWN only operates/sees the
 * tabs assigned to `id`. Omitted = internal caller (settlement, jobs, tests): no restriction.
 * The GraphQL boundary always sets it.
 */
export interface SessionActor { id: string; storeId: string; scope?: 'ALL' | 'OWN' }
