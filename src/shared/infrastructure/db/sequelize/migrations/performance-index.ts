import { createHash } from 'node:crypto'

import type { QueryInterface } from 'sequelize'

/**
 * Non-unique lookup indexes added by migrations, per tenant schema.
 *
 * SQLite index names are global to the database file (not per table), and every tenant lives in
 * the same file, so each name carries a hash of the schema. Postgres scopes names per schema and
 * accepts the same names.
 *
 * Idempotent: an index that already exists is left alone, and a table or column the tenant does
 * not have is skipped. The legacy `public` copies of tenant tables are not indexed.
 */
export interface PerformanceIndex {
  table: string
  fields: readonly string[]
  /** Short suffix, unique within the migration's tag. */
  name: string
  /** Partial index: only the rows matching these equalities (SQLite and Postgres). */
  where?: Readonly<Record<string, string | number>>
}

const ALREADY_EXISTS = /already exists|duplicate key name/i
const MISSING_TABLE = /no such table|does not exist|no description found|unknown table/i
// A tenant whose earlier column migration has not run yet: the lookup stays unindexed instead of blocking its sales.
const MISSING_COLUMN = /no such column|has no column named/i
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const performanceIndexName = (schemaName: string, tag: string, name: string): string =>
  `${tag}_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}_${name}`

const isTenant = (schemaName: string): boolean => schemaName !== 'public'

export async function addPerformanceIndexes (
  qi: QueryInterface, schemaName: string, tag: string, indexes: readonly PerformanceIndex[]
): Promise<void> {
  if (!isTenant(schemaName)) return
  for (const index of indexes) {
    try {
      await qi.addIndex({ tableName: index.table, schema: schemaName }, [...index.fields], {
        name: performanceIndexName(schemaName, tag, index.name),
        ...(index.where ? { where: { ...index.where } } : {})
      })
    } catch (error) {
      if (ALREADY_EXISTS.test(message(error)) || MISSING_TABLE.test(message(error)) || MISSING_COLUMN.test(message(error))) continue
      throw error
    }
  }
}

export async function removePerformanceIndexes (
  qi: QueryInterface, schemaName: string, tag: string, indexes: readonly PerformanceIndex[]
): Promise<void> {
  if (!isTenant(schemaName)) return
  for (const index of indexes) {
    try {
      const name = performanceIndexName(schemaName, tag, index.name)

      if (qi.sequelize.getDialect() === 'postgres') {
        // removeIndex emits an unqualified `DROP INDEX IF EXISTS "name"`: resolved through search_path,
        // it never finds the tenant schema's index and silently does nothing.
        await qi.sequelize.query(`DROP INDEX IF EXISTS "${schemaName.replace(/"/g, '""')}"."${name}"`)
        continue
      }
      await qi.removeIndex({ tableName: index.table, schema: schemaName }, name)
    } catch (error) {
      if (/no such index|does not exist/i.test(message(error)) || MISSING_TABLE.test(message(error))) continue
      throw error
    }
  }
}
