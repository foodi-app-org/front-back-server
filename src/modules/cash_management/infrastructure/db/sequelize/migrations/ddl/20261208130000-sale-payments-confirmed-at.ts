import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

/**
 * Money movements of a period (sales indicators: getTodaySales / getSalesAmountToday, refund reports)
 * filter confirmed payments by "confirmedAt". Without an index every payment of the store is read:
 * 400 k payments, today's indicators took 25 s. Covering direction and amount answers from the index.
 * Tenant-scoped and idempotent.
 */
const TAG = 'spc'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'sale_payments', fields: ['idStore', 'status', 'confirmedAt', 'direction', 'settlementAmountMinor'], name: 'confirmed' }
]

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  await addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  await removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
}
