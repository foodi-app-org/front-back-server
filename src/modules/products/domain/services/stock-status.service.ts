/**
 * Estado de inventario de un producto/complemento: UNA sola regla para listados,
 * reportes y detalle.
 *
 * - UNMANAGED: no gestiona stock.
 * - OUT_OF_STOCK: existencias <= 0.
 * - LOW_STOCK: existencias <= mínimo efectivo. El mínimo efectivo es el mínimo
 *   propio del producto (`minStock` > 0) o, si no tiene, el umbral de la tienda
 *   (configuración "Umbral de stock bajo").
 * - OVERSTOCK: existencias > máximo configurado (`maxStock` > 0).
 * - AVAILABLE: en otro caso.
 */
export type StockStatus = 'UNMANAGED' | 'OUT_OF_STOCK' | 'LOW_STOCK' | 'AVAILABLE' | 'OVERSTOCK'

/** Valor por defecto de la configuración StoreSettings.lowStockThreshold. */
export const DEFAULT_LOW_STOCK_THRESHOLD = 5

export interface StockSnapshot {
  manageStock?: boolean | null
  stock?: number | string | null
  minStock?: number | string | null
  maxStock?: number | string | null
}

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

/** Mínimo con el que se considera "stock bajo": el del producto o el de la tienda. */
export const effectiveLowStockMin = (minStock: unknown, storeThreshold: number): number => {
  const own = toNumber(minStock)

  return own !== null && own > 0 ? own : Math.max(0, storeThreshold)
}

export const resolveStockStatus = (item: StockSnapshot, storeThreshold: number = DEFAULT_LOW_STOCK_THRESHOLD): StockStatus => {
  if (item.manageStock === false) return 'UNMANAGED'
  const stock = toNumber(item.stock) ?? 0

  if (stock <= 0) return 'OUT_OF_STOCK'
  if (stock <= effectiveLowStockMin(item.minStock, storeThreshold)) return 'LOW_STOCK'
  const max = toNumber(item.maxStock)

  if (max !== null && max > 0 && stock > max) return 'OVERSTOCK'

  return 'AVAILABLE'
}

/** Normaliza el valor guardado en configuración (entero 0..10000); null si no es válido. */
export const parseLowStockThreshold = (value: unknown): number | null => {
  const number = toNumber(value)

  if (number === null) return null

  return Math.min(10000, Math.max(0, Math.floor(number)))
}
