import { createHash } from 'node:crypto'
import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Table sessions (open tabs) — phase 2 of table management.
 *
 * - table_sessions: one row per tab. The partial UNIQUE index on (tableId) for
 *   OPEN/PAYMENT_PENDING guarantees ONE active session per table at database
 *   level (Postgres and SQLite both support partial indexes).
 * - table_session_items: consumption lines with price snapshots (minor units).
 *   They are NOT sales: no cash, accounting or stock is touched until the tab is
 *   settled by a sale (RegisterSaleUseCase), which closes it in the same transaction.
 * - table_session_events: audit trail (who did what, version) and idempotency
 *   (UNIQUE requestKey: a retried request is applied once).
 *
 * Additive, tenant-scoped and idempotent.
 */
const SESSIONS = 'table_sessions'
const ITEMS = 'table_session_items'
const EVENTS = 'table_session_events'

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))

const exists = async (qi: QueryInterface, table: { schema: string; tableName: string }): Promise<boolean> => {
  try {
    await qi.describeTable(table)
    return true
  } catch (error) {
    if (missingTable(error)) return false
    throw error
  }
}

const prefix = (schemaName: string): string => `tss_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sessions = { tableName: SESSIONS, schema: schemaName }
  const items = { tableName: ITEMS, schema: schemaName }
  const events = { tableName: EVENTS, schema: schemaName }
  const ix = prefix(schemaName)
  // Checked before the transaction: describeTable runs on its own connection (SQLite would block).
  const [hasSessions, hasItems, hasEvents] = [await exists(qi, sessions), await exists(qi, items), await exists(qi, events)]

  await qi.sequelize.transaction(async transaction => {
    if (!hasSessions) {
      await qi.createTable(sessions, {
        sessionId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        tableId: { type: DataTypes.STRING(36), allowNull: false },
        status: { type: DataTypes.STRING(20), allowNull: false },
        guests: { type: DataTypes.INTEGER, allowNull: true },
        clientId: { type: DataTypes.STRING(36), allowNull: true },
        note: { type: DataTypes.STRING(500), allowNull: true },
        version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
        nextOrderNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
        saleId: { type: DataTypes.STRING(36), allowNull: true },
        saleReference: { type: DataTypes.STRING(100), allowNull: true },
        settledTotal: { type: DataTypes.STRING(40), allowNull: true },
        cancelReason: { type: DataTypes.STRING(500), allowNull: true },
        openedBy: { type: DataTypes.STRING(100), allowNull: false },
        openedAt: { type: DataTypes.DATE, allowNull: false },
        updatedAt: { type: DataTypes.DATE, allowNull: false },
        closedBy: { type: DataTypes.STRING(100), allowNull: true },
        closedAt: { type: DataTypes.DATE, allowNull: true }
      }, { transaction })
      await qi.addIndex(sessions, ['tableId'], {
        unique: true,
        name: `${ix}_one_active`,
        where: { status: ['OPEN', 'PAYMENT_PENDING'] },
        transaction
      })
      await qi.addIndex(sessions, ['saleId'], { unique: true, name: `${ix}_sale`, transaction })
      await qi.addIndex(sessions, ['tableId', 'openedAt'], { name: `${ix}_history`, transaction })
      await qi.addIndex(sessions, ['status'], { name: `${ix}_status`, transaction })
    }

    if (!hasItems) {
      await qi.createTable(items, {
        itemId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        sessionId: { type: DataTypes.STRING(36), allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        orderNumber: { type: DataTypes.INTEGER, allowNull: false },
        pId: { type: DataTypes.STRING(36), allowNull: false },
        productName: { type: DataTypes.STRING(200), allowNull: false },
        quantity: { type: DataTypes.INTEGER, allowNull: false },
        unitPriceMinor: { type: DataTypes.BIGINT, allowNull: false },
        lineTotalMinor: { type: DataTypes.BIGINT, allowNull: false },
        extras: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
        optionals: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
        comment: { type: DataTypes.STRING(500), allowNull: true },
        status: { type: DataTypes.STRING(10), allowNull: false },
        addedBy: { type: DataTypes.STRING(100), allowNull: false },
        addedAt: { type: DataTypes.DATE, allowNull: false },
        voidedBy: { type: DataTypes.STRING(100), allowNull: true },
        voidedAt: { type: DataTypes.DATE, allowNull: true },
        voidReason: { type: DataTypes.STRING(500), allowNull: true },
        // TBL-2 (also added by 20261201090000 to tenants created before it): declared here so a new
        // tenant gets it whatever order the glob yields the two migrations in.
        taxKey: { type: DataTypes.STRING(64), allowNull: true }
      }, { transaction })
      await qi.addIndex(items, ['sessionId', 'status'], { name: `${ix}_items`, transaction })
    }

    if (!hasEvents) {
      await qi.createTable(events, {
        eventId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        sessionId: { type: DataTypes.STRING(36), allowNull: false },
        tableId: { type: DataTypes.STRING(36), allowNull: false },
        type: { type: DataTypes.STRING(40), allowNull: false },
        actorId: { type: DataTypes.STRING(100), allowNull: false },
        version: { type: DataTypes.INTEGER, allowNull: false },
        requestKey: { type: DataTypes.STRING(100), allowNull: true },
        payload: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
        occurredAt: { type: DataTypes.DATE, allowNull: false }
      }, { transaction })
      await qi.addIndex(events, ['requestKey'], { unique: true, name: `${ix}_request`, transaction })
      await qi.addIndex(events, ['sessionId', 'occurredAt'], { name: `${ix}_events`, transaction })
    }
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const tableName of [EVENTS, ITEMS, SESSIONS]) {
    await qi.dropTable({ tableName, schema: schemaName })
  }
}
