import { createHash } from 'node:crypto'
import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Inventory reservations (committed stock) + transactional outbox.
 *
 * inventory_reservations: one row per inventory unit (product/extra) and order line.
 *   UNIQUE (sourceType, sourceId, unitType, unitId) makes reservation idempotent
 *   (a retried order or the backfill never reserves twice).
 *   Committed stock = Σ (quantity − consumedQty − releasedQty) of ACTIVE rows.
 * outbox_events: events written in the SAME transaction as the change and
 *   published after commit (re-published by the sweeper if the process died).
 *
 * Additive, tenant-scoped and idempotent.
 */
const RESERVATIONS = 'inventory_reservations'
const OUTBOX = 'outbox_events'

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

const prefix = (schemaName: string): string => `inv_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const reservations = { tableName: RESERVATIONS, schema: schemaName }
  const outbox = { tableName: OUTBOX, schema: schemaName }
  const ix = prefix(schemaName)
  // Checked before the transaction: describeTable runs on its own connection (SQLite would block).
  const [hasReservations, hasOutbox] = [await exists(qi, reservations), await exists(qi, outbox)]

  await qi.sequelize.transaction(async transaction => {
    if (!hasReservations) {
      await qi.createTable(reservations, {
        reservationId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        unitType: { type: DataTypes.STRING(10), allowNull: false },
        unitId: { type: DataTypes.STRING(36), allowNull: false },
        sourceType: { type: DataTypes.STRING(30), allowNull: false },
        sourceId: { type: DataTypes.STRING(36), allowNull: false },
        sessionId: { type: DataTypes.STRING(36), allowNull: false },
        tableId: { type: DataTypes.STRING(36), allowNull: false },
        quantity: { type: DataTypes.INTEGER, allowNull: false },
        consumedQty: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        releasedQty: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        status: { type: DataTypes.STRING(10), allowNull: false },
        createdBy: { type: DataTypes.STRING(100), allowNull: false },
        createdAt: { type: DataTypes.DATE, allowNull: false },
        updatedAt: { type: DataTypes.DATE, allowNull: false },
        version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }
      }, { transaction })
      await qi.addIndex(reservations, ['sourceType', 'sourceId', 'unitType', 'unitId'], { unique: true, name: `${ix}_source`, transaction })
      await qi.addIndex(reservations, ['unitType', 'unitId', 'status'], { name: `${ix}_unit`, transaction })
      await qi.addIndex(reservations, ['sessionId', 'status'], { name: `${ix}_session`, transaction })
    }

    if (!hasOutbox) {
      await qi.createTable(outbox, {
        eventId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        type: { type: DataTypes.STRING(60), allowNull: false },
        payload: { type: DataTypes.TEXT, allowNull: false },
        createdAt: { type: DataTypes.DATE, allowNull: false },
        publishedAt: { type: DataTypes.DATE, allowNull: true },
        attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
      }, { transaction })
      await qi.addIndex(outbox, ['publishedAt', 'createdAt'], { name: `${ix}_pending`, transaction })
    }
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const tableName of [OUTBOX, RESERVATIONS]) await qi.dropTable({ tableName, schema: schemaName })
}
