import {
 hasPermission, type PermissionAction, type PermissionMap
} from './permission-catalog'

/**
 * Who can work a cash shift. `cash` is the cashier's own shift; `finance` (every shift, ledger, reports)
 * keeps the access it always had. One list for the GraphQL policies, the cash module and the guards that
 * protect an open shift when a role or an employee changes.
 */
type CashGrant = readonly [view: string, action: PermissionAction]

export const CASH_OPEN_GRANTS: readonly CashGrant[] = [['finance', 'create'], ['cash', 'create']]
/** Money out of the drawer that no sale backs: withdrawals, expenses, supplier payments, tips. */
export const CASH_OUT_GRANTS: readonly CashGrant[] = [['finance', 'create'], ['cash', 'update']]
export const CASH_CLOSE_GRANTS: readonly CashGrant[] = [['finance', 'update'], ...CASH_OPEN_GRANTS]
/** Sellers read the register and its shift to know whether they can charge. */
export const CASH_READ_GRANTS: readonly CashGrant[] = [['finance', 'read'], ['orders', 'create'], ...CASH_OPEN_GRANTS, ['cash', 'read']]
/** Shift history, movements and reconciliation: every shift with finance, only the own ones with cash. */
export const CASH_REPORT_GRANTS: readonly CashGrant[] = [['finance', 'read'], ['cash', 'read']]

const grants = (permissions: PermissionMap, anyOf: readonly CashGrant[]): boolean =>
  anyOf.some(([view, action]) => hasPermission(permissions, view, action))

export const canOpenCashShift = (permissions: PermissionMap): boolean => grants(permissions, CASH_OPEN_GRANTS)

/** Whoever opened a shift must keep both to be able to count and close it. */
export const canFinishCashShift = (permissions: PermissionMap): boolean =>
  grants(permissions, CASH_CLOSE_GRANTS) && grants(permissions, CASH_READ_GRANTS)
