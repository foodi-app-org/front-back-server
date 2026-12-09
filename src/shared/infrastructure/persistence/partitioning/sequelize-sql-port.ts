import { QueryTypes, type Sequelize, type Transaction } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { SqlPort } from './sql-port'

/**
 * SqlPort over Sequelize for one tenant. Table names are validated here (letters, digits and
 * underscores) because partition names carry their period (`sale_line_p_2027_q1`).
 */
const TENANT = /^tenant_[a-zA-Z0-9_-]{1,64}$/
const TABLE = /^[a-z][a-z0-9_]{0,95}$/

export class SqlPortError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'SqlPortError'
  }
}

export function quoteTenantTable (db: Sequelize, schema: string, name: string): string {
  if (!TENANT.test(schema)) throw new SqlPortError(`Esquema de comercio inválido: ${schema}`)
  if (!TABLE.test(name)) throw new SqlPortError(`Nombre de tabla inválido: ${name}`)

  return db.getDialect() === 'postgres' ? `"${schema}"."${name}"` : `"${schema}.${name}"`
}

export function sequelizeSqlPort (idStore: string, transaction?: Transaction | null, db: Sequelize = connect()): SqlPort {
  const schema = getTenantName(idStore)

  return {
    dialect: db.getDialect() === 'postgres' ? 'postgres' : 'sqlite',
    table: name => quoteTenantTable(db, schema, name),
    query: async <T = Record<string, unknown>>(sql: string, params: Record<string, unknown> = {}) =>
      await db.query(sql, { replacements: params, type: QueryTypes.SELECT, transaction: transaction ?? undefined }) as T[],
    exec: async (sql, params = {}) => { await db.query(sql, { replacements: params, transaction: transaction ?? undefined }) }
  }
}

/** Runs `work` in a managed transaction (queued behind other writers on SQLite) with a bound port. */
export function inPartitionTransaction<T> (idStore: string, work: (sql: SqlPort, transaction: Transaction) => Promise<T>, db: Sequelize = connect()): Promise<T> {
  return db.transaction(async transaction => work(sequelizeSqlPort(idStore, transaction, db), transaction))
}
