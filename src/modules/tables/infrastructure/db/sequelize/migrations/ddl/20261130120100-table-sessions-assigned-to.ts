import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Operational handler of a tab (`assignedTo`), separate from its immutable author (`openedBy`).
 * Additive and idempotent; existing tabs are backfilled with who opened them, so nobody loses
 * the tabs they are serving after the deploy.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: 'table_sessions', schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await qi.describeTable(table)
  } catch {
    return // Tenant without table sessions yet: its creation migration runs first.
  }
  if (!('assignedTo' in columns)) {
    await qi.addColumn(table, 'assignedTo', { type: DataTypes.STRING(100), allowNull: true })
  }
  const name = qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."table_sessions"` : `"${schemaName}.table_sessions"`

  await qi.sequelize.query(`UPDATE ${name} SET "assignedTo"="openedBy" WHERE "assignedTo" IS NULL`)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: 'table_sessions', schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await qi.describeTable(table)
  } catch {
    return // Table already dropped (its creation migration was reverted first): nothing to undo.
  }
  if ('assignedTo' in columns) await qi.removeColumn(table, 'assignedTo')
}
