import { randomUUID } from 'node:crypto'

import { type QueryInterface,QueryTypes } from 'sequelize'

import type { TransactionPort } from '../../../../../../cash_management/domain/repositories/cash.repository'
import { cashDialect } from '../../../../../../cash_management/infrastructure/db/sequelize/migrations/cash-migration-port'
import { table } from '../../../../../../cash_management/infrastructure/db/sequelize/migrations/cash-schema'
import { ensureAccountingSchema } from '../../../../accounting-schema'

/**
 * Creates and seeds the accounting tables of a NEW tenant. Existing tenants get
 * the same (idempotent) DDL the first time an operation posts an entry, so no
 * historical operation is re-posted: the books start when accounting starts.
 */
export async function up (q: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const db = q.sequelize
  const dialect = cashDialect(db)

  await db.transaction(async transaction => {
    const port: TransactionPort = {
      table: (name: string) => table(dialect, schema, name),
      query: async <T>(sql: string, params: Record<string, unknown> = {}) =>
        await db.query(sql, { type: QueryTypes.SELECT, replacements: params, transaction }) as T[],
      exec: async (sql: string, params: Record<string, unknown> = {}) => { await db.query(sql, { replacements: params, transaction }) }
    }

    await ensureAccountingSchema(port, dialect, schema, randomUUID)
  })
}

export async function down (): Promise<void> {
  throw Error('Forward-only financial migration; no deletions')
}
