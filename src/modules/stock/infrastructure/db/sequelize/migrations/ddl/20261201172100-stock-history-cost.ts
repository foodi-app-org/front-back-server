import { PG_LOCK_TIMEOUT, withLockRetry } from '@shared/infrastructure/db/sequelize/migrations/lock-retry'
import { DataTypes, type QueryInterface,Transaction } from 'sequelize'

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { schema, tableName: 'stock_history' }
  const db = qi.sequelize

  if (db.getDialect() === 'postgres') {
    const name = qi.quoteIdentifier(schema) + '.' + qi.quoteIdentifier(table.tableName)

    await withLockRetry(() => db.transaction(async transaction => {
      await db.query(PG_LOCK_TIMEOUT, { transaction })
      await db.query(`ALTER TABLE ${name}
        ADD COLUMN IF NOT EXISTS "unitCostMinor" BIGINT,
        ADD COLUMN IF NOT EXISTS "valueDeltaMinor" BIGINT,
        ADD COLUMN IF NOT EXISTS "sourceDocType" VARCHAR(40),
        ADD COLUMN IF NOT EXISTS "sourceDocId" VARCHAR(36)`, { transaction })
    }))

    return
  }

  await db.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    const options = { transaction, logging: false as const }
    const columns = await qi.describeTable(table, options)
    const additions = {
      unitCostMinor: DataTypes.BIGINT,
      valueDeltaMinor: DataTypes.BIGINT,
      sourceDocType: DataTypes.STRING(40),
      sourceDocId: DataTypes.STRING(36)
    }

    for (const [column, type] of Object.entries(additions)) {
      if (!(column in columns)) await qi.addColumn(table, column, { type, allowNull: true }, { transaction })
    }
  })
}

export async function down (): Promise<void> {
  throw new Error('Forward-only financial migration; no deletions')
}
