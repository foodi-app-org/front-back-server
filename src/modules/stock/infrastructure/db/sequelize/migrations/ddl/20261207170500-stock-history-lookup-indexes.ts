import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

/**
 * The kardex is read by unit (newest first), by source document (sale or refund) and by date range; all three were full scans (228 ms → 0.18 ms per product at 3.9M movements).
 * Measured in docs/bench/RESULTADOS.md (EXPLAIN QUERY PLAN before/after and write cost).
 * Additive, tenant-scoped and idempotent.
 */
const TAG = 'shx'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'stock_history', fields: ['pId', 'createdAt'], name: 'unit_date' },
  { table: 'stock_history', fields: ['sourceDocType', 'sourceDocId'], name: 'source' },
  { table: 'stock_history', fields: ['createdAt'], name: 'date' },
  // Restocks are a sliver of the kardex (sales are DECREMENT): the refund kardex audit reads them by
  // `type = 'RESTOCK'` plus a text match on `meta`, and walked every movement without this (2.4 s at 416k).
  { table: 'stock_history', fields: ['type', 'createdAt'], name: 'restock', where: { type: 'RESTOCK' } }
]

export const up = (qi: QueryInterface, schemaName: string): Promise<void> => addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
export const down = (qi: QueryInterface, schemaName: string): Promise<void> => removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
