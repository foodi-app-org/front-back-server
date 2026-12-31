/**
 * Where the committed units of a product/extra are, and what the viewer may see of each origin.
 * Pure: the use case loads the rows; access is decided on every request with the central
 * visibility policy (shared/authorization/visibility-scope):
 * - ALL (owner or `<view>.read_all`): full detail of that kind of origin.
 * - OWN: detail only of the origins the viewer handles; the rest is a SUMMARY (kind, units, age).
 * Responsibility is operational, not historical: a tab belongs to its `assignedTo` (fallback
 * `openedBy`); a waitlist order to who parked it or took it. Loading a line does NOT grant access.
 * Inconsistent reservations are classified as anomalies, never shown as normal origins.
 */
import {
 handlesTab, handlesWaitlistOrder, isPersonId, type VisibilityScope
} from '@shared/infrastructure/authorization/visibility-scope'

export type CommitmentSource = 'TABLE' | 'WAITLIST'
export type CommitmentAccess = 'ALLOWED' | 'DENIED'
/**
 * Why it is allowed (HANDLER/CREATOR/FULL_ACCESS) or denied (OTHER_HANDLER/UNKNOWN_HANDLER, or
 * ANOMALY_REVIEW: an anomalous origin, even one of the viewer's own, is reviewed by full-scope staff only).
 */
export type CommitmentReason = 'HANDLER' | 'CREATOR' | 'FULL_ACCESS' | 'OTHER_HANDLER' | 'UNKNOWN_HANDLER' | 'ANOMALY_REVIEW'
/** Domain codes of reservations that do not match a live origin (administrative review). */
export type CommitmentAnomaly =
  | 'ORPHAN_RESERVATION'
  | 'CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS'
  | 'COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS'
  | 'INVALID_RESERVATION_REFERENCE'
  | 'UNKNOWN_OWNER'

/** One ACTIVE reservation joined with its origin (table tab or waitlist sale). */
export interface CommitmentRow {
  sessionId: string
  sourceType: string
  tableId: string | null
  tableName: string | null
  outstanding: number
  reservedBy: string | null
  createdAt: string
  /** table_sessions (TABLE); null when the tab row does not exist. */
  sessionStatus: string | null
  sessionOpenedBy: string | null
  sessionAssignedTo: string | null
  sessionOpenedAt: string | null
  sessionUpdatedAt?: string | null
  sessionCustomerName?: string | null
  /** pending_sales (WAITLIST); status null when the order row does not exist. */
  pendingCreatedBy: string | null
  pendingClaimedBy: string | null
  pendingTicket: string | null
  pendingCustomerName: string | null
  pendingReference: string | null
  pendingStatus: string | null
  pendingCreatedAt?: string | null
  pendingUpdatedAt?: string | null
}

export interface CommitmentViewer {
  userId: string
  scopes: { tables: VisibilityScope; orders: VisibilityScope }
}

export interface CommitmentDetail {
  tableId: string | null
  tableName: string | null
  sessionId: string
  ticket: string | null
  customerName: string | null
  reference: string | null
  status: string | null
  createdAt: string | null
  updatedAt: string | null
  channel: 'POS' | null
  /** User ids that handle it (resolved to names by the use case). */
  handlerIds: string[]
}

export interface CommitmentEntry {
  /** Opaque, stable within one response (`SOURCE:ordinal`); never carries the session/order id. */
  key: string
  source: CommitmentSource
  outstanding: number
  since: string
  access: CommitmentAccess
  reason: CommitmentReason
  /** Set when the reservation does not belong to a live origin (shown as such, never as normal). */
  anomaly: CommitmentAnomaly | null
  /** Null when access is DENIED: denied data never leaves the server. */
  detail: CommitmentDetail | null
}

const WAITLIST = 'PENDING_SALE_LINE'
const ACTIVE_TAB = ['OPEN', 'PAYMENT_PENDING']
const ACTIVE_ORDER = ['PENDING', 'IN_PROGRESS']
const unique = (values: Array<string | null | undefined>): string[] => [...new Set(values.filter(isPersonId).map(value => value.trim()))]
const anomalyOf = (source: CommitmentSource, row: CommitmentRow, handlers: readonly string[]): CommitmentAnomaly | null => {
  if (source === 'TABLE') {
    if (row.sessionStatus === null) return 'ORPHAN_RESERVATION'
    if (!ACTIVE_TAB.includes(row.sessionStatus)) return 'CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS'
  } else {
    if (row.pendingStatus === null) return 'ORPHAN_RESERVATION'
    if (row.pendingStatus === 'COMPLETED') return 'COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS'
    if (!ACTIVE_ORDER.includes(row.pendingStatus)) return 'INVALID_RESERVATION_REFERENCE'
  }

  return handlers.length === 0 ? 'UNKNOWN_OWNER' : null
}

/**
 * Groups reservations by origin and decides access per origin.
 * @param rows - ACTIVE reservations with outstanding > 0 of ONE unit.
 * @param viewer - Current user and its visibility scope per kind of origin.
 * @returns One entry per origin, oldest first, with an opaque key.
 */
export const locateCommitments = (rows: readonly CommitmentRow[], viewer: CommitmentViewer): CommitmentEntry[] => {
  const groups = new Map<string, CommitmentRow[]>()

  for (const row of rows) {
    if (!(row.outstanding > 0)) continue
    const source: CommitmentSource = row.sourceType === WAITLIST ? 'WAITLIST' : 'TABLE'
    const groupKey = `${source}:${row.sessionId}`

    groups.set(groupKey, [...(groups.get(groupKey) ?? []), row])
  }

  const me = viewer.userId.trim()
  const entries: CommitmentEntry[] = []

  for (const [groupKey, group] of groups) {
    const first = group[0]
    const source: CommitmentSource = groupKey.startsWith('WAITLIST:') ? 'WAITLIST' : 'TABLE'
    const since = group.map(row => row.createdAt).sort()[0] ?? first.createdAt
    const outstanding = group.reduce((sum, row) => sum + row.outstanding, 0)
    const scope = source === 'TABLE' ? viewer.scopes.tables : viewer.scopes.orders
    const handlers = source === 'TABLE'
      ? unique([isPersonId(first.sessionAssignedTo) ? first.sessionAssignedTo : first.sessionOpenedBy])
      : unique([first.pendingClaimedBy, first.pendingCreatedBy])
    const anomaly = anomalyOf(source, first, handlers)
    // An origin without a live owner is reviewed by full-scope staff only.
    const handles = anomaly === null && (source === 'TABLE'
      ? handlesTab({ assignedTo: first.sessionAssignedTo, openedBy: first.sessionOpenedBy }, me)
      : handlesWaitlistOrder({ createdBy: first.pendingCreatedBy, claimedBy: first.pendingClaimedBy }, me))
    const reason: CommitmentReason = scope === 'ALL'
      ? 'FULL_ACCESS'
      : anomaly !== null
        ? 'ANOMALY_REVIEW'
        : handlers.length === 0
          ? 'UNKNOWN_HANDLER'
          : !handles
            ? 'OTHER_HANDLER'
            : source === 'WAITLIST' && first.pendingCreatedBy?.trim() === me && isPersonId(first.pendingClaimedBy) && first.pendingClaimedBy.trim() !== me
              ? 'CREATOR'
              : 'HANDLER'
    const access: CommitmentAccess = reason === 'OTHER_HANDLER' || reason === 'UNKNOWN_HANDLER' || reason === 'ANOMALY_REVIEW' ? 'DENIED' : 'ALLOWED'

    entries.push({
      key: '',
      source,
      outstanding,
      since,
      access,
      reason,
      anomaly,
      detail: access === 'DENIED'
        ? null
        : {
            tableId: source === 'TABLE' ? first.tableId : null,
            tableName: source === 'TABLE' ? first.tableName : null,
            sessionId: first.sessionId,
            ticket: source === 'WAITLIST' ? first.pendingTicket : null,
            customerName: source === 'WAITLIST' ? first.pendingCustomerName : first.sessionCustomerName ?? null,
            reference: source === 'WAITLIST' ? first.pendingReference : null,
            status: source === 'WAITLIST' ? first.pendingStatus : first.sessionStatus,
            createdAt: (source === 'WAITLIST' ? first.pendingCreatedAt : first.sessionOpenedAt) ?? null,
            updatedAt: (source === 'WAITLIST' ? first.pendingUpdatedAt : first.sessionUpdatedAt) ?? null,
            channel: (source === 'WAITLIST' ? first.pendingStatus : first.sessionStatus) != null ? 'POS' : null,
            handlerIds: handlers
          }
    })
  }

  // Opaque key assigned after a deterministic sort (age, then kind): never the hidden session/order id.
  return entries
    .sort((a, b) => a.since.localeCompare(b.since) || a.source.localeCompare(b.source))
    .map((entry, index) => ({ ...entry, key: `${entry.source}:${index + 1}` }))
}
