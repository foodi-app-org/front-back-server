/**
 * Visibility scope of operational records (table tabs, POS waitlist orders, their reserved units).
 * One policy for every query, mutation and subscription that exposes them:
 * - ALL: the store owner, or a role with `<view>.read_all`.
 * - OWN: everyone else — only what they handle; the rest is delivered as an aggregated SUMMARY
 *   (quantity, kind, age) without ids, handlers, customers or amounts.
 * Never derived from role names: only from the effective, store-scoped permissions.
 */
export type VisibilityScope = 'ALL' | 'OWN'
export type ScopedView = 'tables' | 'orders'

export interface ScopeAccess {
  idStore: string
  isOwner: boolean
  permissions: unknown
}

const actionsOf = (permissions: unknown, view: ScopedView): readonly unknown[] => {
  if (permissions === null || typeof permissions !== 'object') return []
  if (!Object.prototype.hasOwnProperty.call(permissions, view)) return []
  const actions = (permissions as Record<string, unknown>)[view]

  return Array.isArray(actions) ? actions : []
}

/**
 * @param access - Effective membership of the request (context.access).
 * @param storeId - Store of the session; access of another store grants nothing.
 * @param view - tables (tabs) or orders (waitlist).
 * @returns ALL or OWN (deny-by-default: missing/foreign access is OWN).
 */
export const visibilityScope = (access: ScopeAccess | null | undefined, storeId: string, view: ScopedView): VisibilityScope => {
  if (!access || access.idStore !== storeId) return 'OWN'
  if (access.isOwner) return 'ALL'

  return actionsOf(access.permissions, view).includes('read_all') ? 'ALL' : 'OWN'
}

/**
 * D-12 (RT-06-02): cortesías y descuentos por encima de StoreSettings.maxDiscountPercent. Dueño u
 * `orders.approve`, siempre en la tienda de la sesión. Deny-by-default (sin access → false).
 */
export const canApproveDiscount = (access: ScopeAccess | null | undefined, storeId: string): boolean => {
  if (!access || access.idStore !== storeId) return false

  return access.isOwner === true || actionsOf(access.permissions, 'orders').includes('approve')
}

export interface VisibilityScopes { tables: VisibilityScope; orders: VisibilityScope }

export const visibilityScopes = (access: ScopeAccess | null | undefined, storeId: string): VisibilityScopes => ({
  tables: visibilityScope(access, storeId, 'tables'),
  orders: visibilityScope(access, storeId, 'orders')
})

/**
 * Who may release anomalous commitments: sees every origin (ALL on tables AND orders) and may approve
 * inventory changes (owner or `inventory.approve`), always within the session's store. Deny-by-default.
 */
export const releaseAnomaliesAccess = (access: ScopeAccess | null | undefined, storeId: string): boolean => {
  if (!access || access.idStore !== storeId) return false
  const scopes = visibilityScopes(access, storeId)

  if (scopes.tables !== 'ALL' || scopes.orders !== 'ALL') return false
  if (access.isOwner) return true
  const permissions = access.permissions

  if (permissions === null || typeof permissions !== 'object' || !Object.prototype.hasOwnProperty.call(permissions, 'inventory')) return false
  const actions = (permissions as Record<string, unknown>).inventory

  return Array.isArray(actions) && actions.includes('approve')
}

/** Handler ids that cannot identify a person (system/legacy rows). */
/** Placeholder ids that never name a person (compared trimmed and lower-cased). */
export const NON_PERSON_IDS = ['system', 'migration', 'null', 'undefined', 'unknown'] as const

export const isPersonId = (value: string | null | undefined): value is string => {
  if (typeof value !== 'string') return false
  const id = value.trim()

  return id !== '' && !(NON_PERSON_IDS as readonly string[]).includes(id.toLowerCase())
}

/** OWN rule for a table tab: the assigned handler (falls back to who opened it). */
export const handlesTab = (tab: { assignedTo?: string | null; openedBy?: string | null }, userId: string): boolean => {
  const handler = isPersonId(tab.assignedTo) ? tab.assignedTo : tab.openedBy

  return isPersonId(handler) && handler.trim() === userId.trim()
}

/** OWN rule for a waitlist order: who parked it or who has it taken. */
export const handlesWaitlistOrder = (order: { createdBy?: string | null; claimedBy?: string | null }, userId: string): boolean => {
  const me = userId.trim()

  return [order.createdBy, order.claimedBy].some(id => isPersonId(id) && id.trim() === me)
}
