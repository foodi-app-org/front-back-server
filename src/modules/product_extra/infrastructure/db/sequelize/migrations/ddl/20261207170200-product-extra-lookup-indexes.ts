import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

/**
 * Extras are always read by their product (catalog) or by their sold line (ticket); both were full scans.
 * Measured in docs/bench/RESULTADOS.md (EXPLAIN QUERY PLAN before/after and write cost).
 * Additive, tenant-scoped and idempotent.
 */
const TAG = 'pex'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'products_extras', fields: ['pId'], name: 'product' }
]

export const up = (qi: QueryInterface, schemaName: string): Promise<void> => addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
export const down = (qi: QueryInterface, schemaName: string): Promise<void> => removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
