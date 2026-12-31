import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * pending_sales: ventas en espera del POS (carrito guardado para retomarlo).
 *
 * - `id` lo genera el cliente: guardar es un upsert idempotente (un reintento
 *   no duplica la orden).
 * - `ticket` único por comercio, visible al cajero.
 * - `version` para concurrencia optimista: retomar es atómico.
 * - `snapshot` TEXT con el carrito JSON (portable entre Postgres y SQLite).
 *
 * No toca stock, caja ni contabilidad. Aditiva, por tenant e idempotente.
 */
const TABLE = 'pending_sales'
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))
const prefix = (schemaName: string): string => `pds_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: TABLE, schema: schemaName }

  try {
    await qi.describeTable(table)

    return
  } catch (error) {
    if (!missingTable(error)) throw error
  }

  const ix = prefix(schemaName)

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(table, {
      id: { type: DataTypes.STRING(64), primaryKey: true, allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      ticket: { type: DataTypes.STRING(40), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false },
      reference: { type: DataTypes.STRING(120), allowNull: true },
      customerName: { type: DataTypes.STRING(150), allowNull: true },
      customerPhone: { type: DataTypes.STRING(40), allowNull: true },
      customerDocument: { type: DataTypes.STRING(40), allowNull: true },
      itemsSummary: { type: DataTypes.STRING(500), allowNull: false, defaultValue: '' },
      itemCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      total: { type: DataTypes.STRING(40), allowNull: false },
      snapshot: { type: DataTypes.TEXT, allowNull: false },
      version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      createdBy: { type: DataTypes.STRING(100), allowNull: false },
      updatedBy: { type: DataTypes.STRING(100), allowNull: false },
      claimedBy: { type: DataTypes.STRING(100), allowNull: true },
      saleReference: { type: DataTypes.STRING(100), allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
      completedAt: { type: DataTypes.DATE, allowNull: true }
    }, { transaction })
    await qi.addIndex(table, ['ticket'], { unique: true, name: `${ix}_ticket`, transaction })
    await qi.addIndex(table, ['status', 'updatedAt'], { name: `${ix}_status`, transaction })
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  try {
    await qi.dropTable({ tableName: TABLE, schema: schemaName })
  } catch (error) {
    if (!missingTable(error)) throw error
  }
}
