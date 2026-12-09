import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

/**
 * Catalog lookups by barcode, reference, category and name prefix, and sold lines by sale reference, were full scans.
 * Measured in docs/bench/RESULTADOS.md (EXPLAIN QUERY PLAN before/after and write cost).
 * Additive, tenant-scoped and idempotent.
 */
const TAG = 'prx'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'product_models', fields: ['ProBarCode'], name: 'barcode' },
  { table: 'product_models', fields: ['pCode'], name: 'code' },
  { table: 'product_models', fields: ['carProId', 'pState'], name: 'category' },
  { table: 'product_models', fields: ['pState', 'pName'], name: 'state_name' }
]

export const up = (qi: QueryInterface, schemaName: string): Promise<void> => addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
export const down = (qi: QueryInterface, schemaName: string): Promise<void> => removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
