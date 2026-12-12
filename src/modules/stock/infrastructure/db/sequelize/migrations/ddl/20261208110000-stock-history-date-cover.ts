import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

import { INDEXES as LOOKUP } from './20261207170500-stock-history-lookup-indexes'

/**
 * Date-range reads of the kardex (movements per day, weekly comparison, stock report) aggregate
 * "type" and "delta" over "createdAt". With an index on "createdAt" alone every movement in the
 * range is also read from the table; covering them reads the index only. 1 M sales, 38.6 M movements
 * (docs/bench/RESULTADOS.md): quarter sum 7.5 s → 87 ms, movements per day of a quarter 7.6 s → 1.0 s,
 * weekly comparison 2.5 s → 185 ms. Replaces the date-only index (same number of indexes to write).
 * Tenant-scoped and idempotent.
 */
const TAG = 'shx'
const DATE_ONLY = LOOKUP.filter(index => index.name === 'date')
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'stock_history', fields: ['createdAt', 'type', 'delta'], name: 'date_cover' }
]

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  await addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
  await removePerformanceIndexes(qi, schemaName, TAG, DATE_ONLY)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  await addPerformanceIndexes(qi, schemaName, TAG, DATE_ONLY)
  await removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
}
