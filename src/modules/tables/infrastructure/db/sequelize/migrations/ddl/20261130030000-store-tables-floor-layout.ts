import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Floor plan: each table keeps its position, rotation and chairs (JSON). Additive and
 * idempotent; tables without it keep the automatic layout.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: 'store_tables', schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await qi.describeTable(table)
  } catch {
    return // Tenant without tables yet: the table migration creates it first.
  }
  if (!('floorLayout' in columns)) {
    await qi.addColumn(table, 'floorLayout', { type: DataTypes.TEXT, allowNull: true })
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.removeColumn({ tableName: 'store_tables', schema: schemaName }, 'floorLayout')
}
