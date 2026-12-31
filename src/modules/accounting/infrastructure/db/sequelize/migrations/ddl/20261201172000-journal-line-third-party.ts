import { randomUUID } from 'node:crypto'

import { lockStoreMappings } from '@modules/accounting/application/ledger'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { PG_LOCK_TIMEOUT, withLockRetry } from '@shared/infrastructure/db/sequelize/migrations/lock-retry'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { DataTypes, type QueryInterface,Transaction } from 'sequelize'

import { ensureAccountingSchema, seedValuationMappings } from '../../../../accounting-schema'

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const table = { schema, tableName: 'journal_entry_lines' }
  const db = qi.sequelize
  const postgres = db.getDialect() === 'postgres'

  if (postgres) {
    const name = qi.quoteIdentifier(schema) + '.' + qi.quoteIdentifier(table.tableName)

    await withLockRetry(() => db.transaction(async transaction => {
      await db.query(PG_LOCK_TIMEOUT, { transaction })
      await db.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS "thirdPartyId" VARCHAR(36)`, { transaction })
    }))
  } else {
    await db.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
      const options = { transaction, logging: false as const }
      const columns = await qi.describeTable(table, options)

      if (!columns.thirdPartyId) {
        await qi.addColumn(table, 'thirdPartyId', { type: DataTypes.STRING(36), allowNull: true }, { transaction })
      }
    })
  }

  const store = removeTenantPrefix(schema)
  const repository = new SequelizeCashRepository(store, db)
  const dialect = postgres ? 'postgres' : 'sqlite'

  // Repair legacy defaults before taking the mapping lock. Commit any journal DDL first.
  await withLockRetry(() => repository.transaction(async tx => {
    if (postgres) await tx.exec(PG_LOCK_TIMEOUT)
    await ensureAccountingSchema(tx, dialect, schema, randomUUID, { seedValuation: false })
  }))
  await withLockRetry(() => repository.transaction(async tx => {
    if (postgres) await tx.exec(PG_LOCK_TIMEOUT)
    await lockStoreMappings(tx, store, dialect)
    await seedValuationMappings(tx, store)
  }))
}

export async function down (): Promise<void> {
  throw new Error('Forward-only financial migration; no deletions')
}
