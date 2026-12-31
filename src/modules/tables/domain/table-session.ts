/**
 * Table sessions (open tabs): pure domain rules, no persistence.
 *
 * Three independent states, never mixed:
 * - table catalog state  (store_tables.tableState: active/inactive)  → administrative
 * - session state        (OPEN / PAYMENT_PENDING / CLOSED / CANCELLED) → operational
 * - sale / payment state (orders_statuses + sale_payments)              → financial
 * The table's operational status is DERIVED from the first two (single source of truth).
 */

/** MERGED: its lines were moved into another tab (mergedIntoSessionId); terminal, never has a sale. */
export const TABLE_SESSION_STATUSES = ['OPEN', 'PAYMENT_PENDING', 'CLOSED', 'CANCELLED', 'MERGED'] as const
export type TableSessionStatus = typeof TABLE_SESSION_STATUSES[number]
export const ACTIVE_SESSION_STATUSES: readonly TableSessionStatus[] = ['OPEN', 'PAYMENT_PENDING']

export type TableOperationalStatus = 'AVAILABLE' | 'OCCUPIED' | 'PAYMENT_PENDING' | 'INACTIVE'

export const TABLE_EVENT_TYPES = [
  'TABLE_SESSION_OPENED',
  'TABLE_SESSION_UPDATED',
  'TABLE_ORDER_ADDED',
  /** First time a kitchen order came out of the printer: later prints of it are copies. */
  'TABLE_ORDER_PRINTED',
  'TABLE_PAYMENT_REQUESTED',
  'TABLE_PAYMENT_REGISTERED',
  'TABLE_SESSION_CLOSED',
  'TABLE_SESSION_CANCELLED',
  'TABLE_SESSION_TRANSFERRED',
  'TABLE_SESSION_ASSIGNED',
  'TABLE_SALE_REGISTERED',
  // Grouped tables ("unificar mesas") and moved lines ("separar").
  'TABLE_SESSIONS_MERGED',
  'TABLE_LINKED',
  'TABLE_UNLINKED',
  'TABLE_ITEMS_MOVED',
  // Table catalog (create / edit / activate / deactivate): devices reload the floor.
  'TABLE_CATALOG_CHANGED'
] as const
export type TableEventType = typeof TABLE_EVENT_TYPES[number]

/** Business rule violations, mapped to `{ success:false, code }` responses. */
export class TableSessionError extends Error {
  constructor (readonly code: string, message: string, readonly details: Record<string, unknown> | null = null) {
    super(message)
    this.name = 'TableSessionError'
  }
}

export const failSession = (code: string, message: string): never => { throw new TableSessionError(code, message) }

export interface TableSession {
  sessionId: string
  idStore: string
  tableId: string
  status: TableSessionStatus
  guests: number | null
  clientId: string | null
  note: string | null
  version: number
  nextOrderNumber: number
  saleId: string | null
  saleReference: string | null
  settledTotal: string | null
  cancelReason: string | null
  openedBy: string
  /** Operational handler (who serves it now). Null on legacy rows: falls back to openedBy. */
  assignedTo: string | null
  openedAt: string
  updatedAt: string
  closedBy: string | null
  closedAt: string | null
  /** Set when this tab was merged into another one (status MERGED). */
  mergedIntoSessionId?: string | null
}

export interface SessionExtra { exPid: string; name: string; unitPriceMinor: string; quantity: number }

export interface TableSessionItem {
  itemId: string
  sessionId: string
  orderNumber: number
  pId: string
  productName: string
  quantity: number
  unitPriceMinor: string
  lineTotalMinor: string
  extras: SessionExtra[]
  optionals: unknown[]
  comment: string | null
  status: 'ACTIVE' | 'VOID'
  addedBy: string
  addedAt: string
  voidedBy: string | null
  voidedAt: string | null
  voidReason: string | null
  /**
   * Product fiscal category when the line was added (`taxCode|INCLUDED|ADDED`, see `fiscalKey`).
   * Null on lines added before it was recorded: those are not compared.
   */
  taxKey?: string | null
}

/**
 * Product fiscal category as a comparable key. A tab is charged with the category in force at
 * the sale (TBL-1), so a change since the line was added must be reviewed (repriced) first.
 */
export const fiscalKey = (taxCode: unknown, priceIncludesTax: unknown): string =>
  `${taxCode == null ? '' : String(taxCode)}|${priceIncludesTax == null ? '' : priceIncludesTax ? 'INCLUDED' : 'ADDED'}`

export const isActiveSession = (status: TableSessionStatus): boolean => ACTIVE_SESSION_STATUSES.includes(status)

/** Operational status of a table: catalog state first, then its active session. */
export function deriveTableStatus (tableState: number, session: Pick<TableSession, 'status'> | null): TableOperationalStatus {
  if (Number(tableState) === 0) return 'INACTIVE'
  if (!session || !isActiveSession(session.status)) return 'AVAILABLE'

  return session.status === 'PAYMENT_PENDING' ? 'PAYMENT_PENDING' : 'OCCUPIED'
}

export function assertActive (session: TableSession | null | undefined): asserts session is TableSession {
  if (!session) failSession('TABLE_SESSION_NOT_FOUND', 'La cuenta de la mesa no existe')
  if (!isActiveSession(session!.status)) {
    failSession('TABLE_SESSION_NOT_ACTIVE', session!.status === 'CLOSED'
      ? 'La cuenta ya fue cobrada y cerrada'
      : session!.status === 'MERGED'
        ? 'Esta cuenta se unió a otra mesa. Recarga el salón.'
        : 'La cuenta fue cancelada')
  }
}

/** Optimistic concurrency: the client must have seen the current version. */
export function assertVersion (session: TableSession, expected: unknown): void {
  if (expected == null) return
  if (Number(expected) !== session.version) {
    failSession('TABLE_SESSION_VERSION_CONFLICT', 'Otro dispositivo modificó esta cuenta. Revisa los cambios y vuelve a intentarlo.')
  }
}

export const positiveInt = (value: unknown, field: string, max = 1000): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    failSession('TABLE_SESSION_INVALID_INPUT', `${field} debe ser un entero entre 1 y ${max}`)
  }

  return value as number
}

export const optionalText = (value: unknown, field: string, max = 500): string | null => {
  if (value == null) return null
  if (typeof value !== 'string') return failSession('TABLE_SESSION_INVALID_INPUT', `${field} inválido`)
  const trimmed = value.trim()

  if (trimmed.length > max) failSession('TABLE_SESSION_INVALID_INPUT', `${field} supera ${max} caracteres`)

  return trimmed === '' ? null : trimmed
}

/**
 * Exact line total in minor units: unit × quantity + Σ extra.unit × extra.quantity.
 * As in the sale, an extra's quantity is the total for the line (stock decrements it as is).
 */
export function lineTotalMinor (unitPriceMinor: bigint, quantity: number, extras: readonly { unitPriceMinor: string; quantity: number }[]): bigint {
  const extrasTotal = extras.reduce((sum, extra) => sum + BigInt(extra.unitPriceMinor) * BigInt(extra.quantity), BigInt(0))

  return unitPriceMinor * BigInt(quantity) + extrasTotal
}

export interface SessionTotals {
  consumedMinor: bigint
  paidMinor: bigint
  pendingMinor: bigint
  itemCount: number
  orderCount: number
}

/**
 * Consumed = active items. Paid = consumed only once the tab was settled by a
 * (fully paid) sale; existing payments are single and complete, so there is no
 * partial-payment state. Pending = consumed − paid.
 */
export function sessionTotals (session: Pick<TableSession, 'status'>, items: readonly Pick<TableSessionItem, 'status' | 'quantity' | 'lineTotalMinor' | 'orderNumber'>[]): SessionTotals {
  const active = items.filter(item => item.status === 'ACTIVE')
  const consumedMinor = active.reduce((sum, item) => sum + BigInt(item.lineTotalMinor), BigInt(0))
  const paidMinor = session.status === 'CLOSED' ? consumedMinor : BigInt(0)

  return {
    consumedMinor,
    paidMinor,
    pendingMinor: consumedMinor - paidMinor,
    itemCount: active.reduce((sum, item) => sum + item.quantity, 0),
    orderCount: new Set(active.map(item => item.orderNumber)).size
  }
}

/**
 * The sale must settle EXACTLY what the tab consumed: same product quantities
 * and same extra quantities (aggregated, so the POS may merge identical lines).
 */
export function sameConsumption (
  items: readonly Pick<TableSessionItem, 'status' | 'pId' | 'quantity' | 'extras'>[],
  lines: readonly { pId: string; quantity: number; extras: readonly { exPid: string; quantity: number }[] }[]
): boolean {
  const tally = (entries: Array<[string, number]>) => {
    const map = new Map<string, number>()

    for (const [key, quantity] of entries) map.set(key, (map.get(key) ?? 0) + quantity)

    return map
  }
  const session = tally(items.filter(item => item.status === 'ACTIVE').flatMap(item => [
    [`p:${item.pId}`, item.quantity] as [string, number],
    ...item.extras.map(extra => [`e:${item.pId}:${extra.exPid}`, extra.quantity] as [string, number])
  ]))
  const sale = tally(lines.flatMap(line => [
    [`p:${line.pId}`, line.quantity] as [string, number],
    ...line.extras.map(extra => [`e:${line.pId}:${extra.exPid}`, extra.quantity] as [string, number])
  ]))

  if (session.size !== sale.size) return false
  for (const [key, quantity] of session) if (sale.get(key) !== quantity) return false

  return true
}

/* ------------------------- unificar / separar -------------------------- */

export const MAX_GUESTS = 99
const NOTE_MAX = 500

/**
 * New order numbers for lines moved into a tab: each source order keeps its identity (its lines
 * stay together) and is appended after the target's last order, in the original order.
 */
export function renumberOrders (nextOrderNumber: number, items: readonly Pick<TableSessionItem, 'orderNumber'>[]): {
  orderMap: Map<number, number>
  nextOrderNumber: number
} {
  const orders = [...new Set(items.map(item => item.orderNumber))].sort((a, b) => a - b)
  const orderMap = new Map(orders.map((order, index) => [order, nextOrderNumber + index]))

  return { orderMap, nextOrderNumber: nextOrderNumber + orders.length }
}

/**
 * Header of the target tab after merging other tabs into it. The target keeps its client and
 * handler; guests add up (capped); notes are kept, distinct; a requested bill is no longer valid
 * (its lines changed), so the tab goes back to OPEN.
 */
export function mergeSessionFields (
  target: Pick<TableSession, 'guests' | 'note' | 'status'>,
  sources: ReadonlyArray<Pick<TableSession, 'guests' | 'note'>>
): Pick<TableSession, 'guests' | 'note' | 'status'> {
  const all = [target, ...sources]
  const counted = all.map(session => session.guests).filter((guests): guests is number => guests != null)
  const guests = counted.length === 0 ? null : Math.min(MAX_GUESTS, counted.reduce((sum, value) => sum + value, 0))
  const notes = [...new Set(all.map(session => session.note?.trim() ?? '').filter(note => note !== ''))]
  const note = notes.length === 0 ? null : notes.join(' · ').slice(0, NOTE_MAX)

  return { guests, note, status: sources.length > 0 ? 'OPEN' : target.status }
}
