import { createHash } from 'node:crypto'
import { STRING, type QueryInterface } from 'sequelize'

import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

/**
 * Sale ↔ table history (phase 1 of table sessions).
 *
 * - tableNameSnapshot / tableSectionSnapshot: the table as it was when the sale
 *   was registered, so history survives renames and deactivation, and the
 *   `table` GraphQL field resolves from the row itself (no N+1).
 * - tableSessionId: the table session (open tab) this sale settled, if any.
 * - (tableId, createdAt) index: "sales of table X" and the table filter.
 *
 * Additive and idempotent: safe on existing and new tenants.
 */
const COLUMNS = ['tableNameSnapshot', 'tableSectionSnapshot', 'tableSessionId'] as const

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))

const indexName = (schemaName: string): string =>
  `ost_${createHash('sha256').update(schemaName).digest('hex').slice(0, 16)}_table_date_idx`

export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const orders = { schema: schemaName, tableName: STATUS_ORDER_MODEL }

  let columns: Record<string, unknown>
  try {
    columns = await qi.describeTable(orders)
  } catch (error) {
    if (missingTable(error)) return
    throw error
  }

  for (const column of COLUMNS) {
    if (!Object.prototype.hasOwnProperty.call(columns, column)) {
      await qi.addColumn(orders, column, {
        type: column === 'tableSessionId' ? STRING(36) : STRING(100),
        allowNull: true
      })
    }
  }

  const name = indexName(schemaName)
  const indexes = await qi.showIndex(orders) as Array<{ name: string }>
  if (!indexes.some(index => index.name === name)) {
    await qi.addIndex(orders, ['tableId', 'createdAt'], { name })
  }
}

export const down = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const orders = { schema: schemaName, tableName: STATUS_ORDER_MODEL }
  await qi.removeIndex(orders, indexName(schemaName)).catch(() => undefined)
  for (const column of COLUMNS) {
    await qi.removeColumn(orders, column).catch(() => undefined)
  }
}
