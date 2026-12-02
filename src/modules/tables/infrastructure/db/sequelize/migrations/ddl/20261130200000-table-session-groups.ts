import { createHash } from 'crypto'
import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Grouped tables ("unificar mesas"):
 * - table_session_tables: extra tables served by one tab (the tab's own table stays in
 *   table_sessions.tableId). The partial UNIQUE index on (tableId) WHERE unlinkedAt IS NULL is the
 *   final guarantee that a table belongs to at most one active group.
 * - table_sessions.mergedIntoSessionId: a tab whose lines were merged into another one ends in
 *   status MERGED pointing to it (audit trail; it never has a sale).
 * Additive and idempotent.
 */
const SESSIONS = 'table_sessions'
const LINKS = 'table_session_tables'

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))

const describe = async (qi: QueryInterface, table: { schema: string; tableName: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table) as Record<string, unknown>
  } catch (error) {
    if (missingTable(error)) return null
    throw error
  }
}

const prefix = (schemaName: string): string => `tsg_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sessions = { tableName: SESSIONS, schema: schemaName }
  const links = { tableName: LINKS, schema: schemaName }
  const ix = prefix(schemaName)
  // Checked before the transaction: describeTable runs on its own connection (SQLite would block).
  const sessionColumns = await describe(qi, sessions)
  if (sessionColumns === null) return // Tenant without table sessions yet: its creation migration runs first.
  const hasLinks = (await describe(qi, links)) !== null

  await qi.sequelize.transaction(async transaction => {
    if (!('mergedIntoSessionId' in sessionColumns)) {
      await qi.addColumn(sessions, 'mergedIntoSessionId', { type: DataTypes.STRING(36), allowNull: true }, { transaction })
    }
    if (!hasLinks) {
      await qi.createTable(links, {
        linkId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        idStore: { type: DataTypes.STRING(36), allowNull: false },
        sessionId: { type: DataTypes.STRING(36), allowNull: false },
        tableId: { type: DataTypes.STRING(36), allowNull: false },
        linkedBy: { type: DataTypes.STRING(100), allowNull: false },
        linkedAt: { type: DataTypes.DATE, allowNull: false },
        unlinkedAt: { type: DataTypes.DATE, allowNull: true }
      }, { transaction })
      await qi.addIndex(links, ['tableId'], { unique: true, name: `${ix}_one_group`, where: { unlinkedAt: null }, transaction })
      await qi.addIndex(links, ['sessionId', 'unlinkedAt'], { name: `${ix}_session`, transaction })
    }
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sessions = { tableName: SESSIONS, schema: schemaName }
  const links = { tableName: LINKS, schema: schemaName }
  if ((await describe(qi, links)) !== null) await qi.dropTable(links)
  const columns = await describe(qi, sessions)
  if (columns !== null && 'mergedIntoSessionId' in columns) await qi.removeColumn(sessions, 'mergedIntoSessionId')
}
