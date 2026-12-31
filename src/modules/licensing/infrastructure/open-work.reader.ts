import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { isMissingTable } from '@modules/order_notifications/infrastructure/missing-table'
import { ACTIVE_STATUSES } from '@modules/pending_sales/domain/pending-sale'

type Check = readonly [table: string, id: string, open: string, params: Record<string, unknown>]

const ORDERS: readonly Check[] = [
  ['table_sessions', 'sessionId', '"status" IN (\'OPEN\',\'PAYMENT_PENDING\')', {}],
  ['pending_sales', 'id', '"status" IN (:statuses)', { statuses: [...ACTIVE_STATUSES] }]
]
/** Plain SQL: `table_sessions`, `pending_sales` and `cash_sessions` have no registered Sequelize model. */
const anyOpen = async (idStore: string, checks: readonly Check[]): Promise<boolean> => {
  const repository = new SequelizeCashRepository(idStore)

  for (const [table, id, open, params] of checks) {
    try {
      // One read each: on PostgreSQL a missing table aborts its whole transaction.
      const rows = await repository.read(async tx => await tx.query(
        `SELECT "${id}" FROM ${tx.table(table)} WHERE "idStore"=:idStore AND ${open} LIMIT 1`, { ...params, idStore }))

      if (rows.length > 0) return true
    } catch (error) {
      // A store not migrated yet has nothing open there.
      if (!isMissingTable(error)) throw error
    }
  }

  return false
}

/** Tabs or parked orders still to be charged. */
export const hasOpenOrders = async (idStore: string): Promise<boolean> => await anyOpen(idStore, ORDERS)

/**
 * Whether something was left open that this user can finish: a tab, a parked order or their own cash shift
 * (only its operator may close it, so somebody else's must not keep the owner from being asked for a plan).
 */
export const hasOpenWork = async (idStore: string, userId: string | null): Promise<boolean> => await anyOpen(idStore, [
  ...ORDERS,
  ['cash_sessions', 'id', '"status"<>\'CLOSED\' AND "openedBy"=:userId', { userId }]
])
