import type { InventoryStatusFilter } from '../../domain/services/inventory-summary.service'

/**
 * Fragmentos SQL de la regla de estado de inventario sobre lo FÍSICO (filas sin reservas activas;
 * las reservadas las corrige el dominio con `applyReservations`/`reservedMatching`).
 *
 * SQL en texto (no atributos del modelo) porque son agregaciones condicionales: un solo recorrido
 * del resultado filtrado da todos los indicadores (estrategia B del informe de rendimiento,
 * docs/bench/product-inventory-summary.md). CASE en vez de MAX/GREATEST: igual en SQLite y PG.
 * Columnas sin calificar: se usan en consultas de una sola tabla (product_models).
 * El umbral se incrusta como entero saneado (0..10000), no como reemplazo: el WHERE de búsqueda
 * (FTS5/pg_trgm) ya viene escapado y no debe pasar por otra sustitución de parámetros.
 */
const MANAGED = '"manageStock"'
const STOCK = 'COALESCE("stock", 0)'
const threshold = (value: number): number => Math.min(10000, Math.max(0, Math.trunc(Number(value) || 0)))
const MIN = '(CASE WHEN COALESCE("minStock", 0) > 0 THEN "minStock" ELSE :threshold END)'
// COALESCE: con maxStock NULL, `NOT (NULL > 0 AND …)` sería NULL y la fila no contaría como disponible.
const OVER = `(COALESCE("maxStock", 0) > 0 AND ${STOCK} > "maxStock")`
const RULES: Record<InventoryStatusFilter, string> = {
  MANAGED,
  UNMANAGED: `NOT ${MANAGED}`,
  OUT_OF_STOCK: `${MANAGED} AND ${STOCK} <= 0`,
  LOW_STOCK: `${MANAGED} AND ${STOCK} > 0 AND ${STOCK} <= ${MIN}`,
  OVERSTOCK: `${MANAGED} AND ${STOCK} > ${MIN} AND ${OVER}`,
  AVAILABLE: `${MANAGED} AND ${STOCK} > ${MIN} AND NOT ${OVER}`
}

/** Predicado del estado físico con el umbral de la tienda. */
export const physicalStatusSql = (filter: InventoryStatusFilter, lowStockThreshold: number): string =>
  `(${RULES[filter].split(':threshold').join(String(threshold(lowStockThreshold)))})`

const countWhen = (filter: InventoryStatusFilter, lowStockThreshold: number): string =>
  `SUM(CASE WHEN ${physicalStatusSql(filter, lowStockThreshold)} THEN 1 ELSE 0 END)`

/** Atributos agregados (alias → expresión) para `findAll({ attributes, raw: true })`. */
export const inventorySummaryAggregates = (lowStockThreshold: number): Array<[string, string]> => [
  ['total', 'COUNT(*)'],
  ['managed', countWhen('MANAGED', lowStockThreshold)],
  ['unmanaged', countWhen('UNMANAGED', lowStockThreshold)],
  ['outOfStock', countWhen('OUT_OF_STOCK', lowStockThreshold)],
  ['lowStock', countWhen('LOW_STOCK', lowStockThreshold)],
  ['overStock', countWhen('OVERSTOCK', lowStockThreshold)],
  ['available', countWhen('AVAILABLE', lowStockThreshold)],
  ['stockValue', `SUM(CASE WHEN ${MANAGED} AND ${STOCK} > 0 THEN COALESCE("ProPrice", 0) * ${STOCK} ELSE 0 END)`]
]
