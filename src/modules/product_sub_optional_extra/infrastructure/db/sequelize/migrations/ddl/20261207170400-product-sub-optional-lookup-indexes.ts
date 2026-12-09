import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

/**
 * Sub-options are always read by their optional group; without the index SQLite built a temporary index on every read.
 * Measured in docs/bench/RESULTADOS.md (EXPLAIN QUERY PLAN before/after and write cost).
 * Additive, tenant-scoped and idempotent.
 */
const TAG = 'psx'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'products_sub_optional_extras', fields: ['opExPid'], name: 'group' }
]

export const up = (qi: QueryInterface, schemaName: string): Promise<void> => addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
export const down = (qi: QueryInterface, schemaName: string): Promise<void> => removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
