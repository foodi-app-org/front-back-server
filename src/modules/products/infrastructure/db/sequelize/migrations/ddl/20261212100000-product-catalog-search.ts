import type { QueryInterface } from 'sequelize'

import { addPerformanceIndexes, type PerformanceIndex, removePerformanceIndexes } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

import { installProductSearchIndex, removeProductSearchIndex } from '../../product-search-index'

/**
 * Catálogo grande (`productFoodsAll`), medido en el vault (Rendimiento › Búsqueda de catálogo):
 * - `(createdAt, pId)`: orden por defecto del listado. Sin él SQLite ordenaba la tabla entera
 *   en un B-tree temporal por página.
 * - Índice de texto del nombre (FTS5 trigram con contenido externo en SQLite, GIN pg_trgm en
 *   PostgreSQL) con triggers y carga inicial; ver `product-search-index.ts`.
 * Incremental e idempotente: corre en comercios nuevos y existentes (runTenantMigrations).
 */
const TAG = 'pcs'
export const INDEXES: readonly PerformanceIndex[] = [
  { table: 'product_models', fields: ['createdAt', 'pId'], name: 'created' }
]

export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  await addPerformanceIndexes(qi, schemaName, TAG, INDEXES)
  await installProductSearchIndex(qi.sequelize, schemaName)
}

export const down = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  await removeProductSearchIndex(qi.sequelize, schemaName)
  await removePerformanceIndexes(qi, schemaName, TAG, INDEXES)
}
