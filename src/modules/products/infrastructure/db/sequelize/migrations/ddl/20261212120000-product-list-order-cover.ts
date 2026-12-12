import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

import { INDEXES as ORDER_ONLY } from './20261212100000-product-catalog-search'

/**
 * Páginas profundas de `productFoodsAll` (p. ej. página 25.000 × 40 = OFFSET 999.960): con
 * `(createdAt, pId)` el salto leía cada fila de la tabla solo para evaluar `pState` (1 M: 7,4 s).
 * `(createdAt, pId, pState)` resuelve orden, filtro y salto dentro del índice; la tabla solo se
 * lee para las filas de la página (38 ms). Reemplaza al índice de orden anterior (mismo prefijo).
 * Incremental e idempotente; medido en el vault (ADR-P14).
 */
const TAG = 'pcs'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'product_models', fields: ['createdAt', 'pId', 'pState'], name: 'created_state' }
]

export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  await addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
  await removePerformanceIndexes(qi, schemaName, TAG, ORDER_ONLY)
}

export const down = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  await addPerformanceIndexes(qi, schemaName, TAG, ORDER_ONLY)
  await removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
}
