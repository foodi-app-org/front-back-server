import {
 effectiveLowStockMin, type StockSnapshot, type StockStatus
} from './stock-status.service'

/**
 * Indicadores del catálogo de productos (pantalla Productos) sobre TODO el resultado filtrado,
 * no sobre la página cargada.
 *
 * Estado = regla del listado en tiempo real (front `stockStatusOf`): se mide sobre lo VENDIBLE
 * (físico − comprometido en mesas abiertas); sobre-stock se mide contra lo físico.
 * Valor en stock = valor COMERCIAL (precio de venta × existencias físicas de los productos con
 * control de stock). No es la valoración contable a costo.
 */
export interface InventorySummary {
  total: number
  managed: number
  unmanaged: number
  available: number
  lowStock: number
  outOfStock: number
  overStock: number
  /** Σ precio × existencias físicas (> 0) de los productos con control de stock. */
  stockValue: number
}

/** Filtro de inventario del listado: estado o solo "con control de stock". */
export type InventoryStatusFilter = StockStatus | 'MANAGED'

export const INVENTORY_STATUS_FILTERS: readonly InventoryStatusFilter[] =
  ['MANAGED', 'UNMANAGED', 'OUT_OF_STOCK', 'LOW_STOCK', 'AVAILABLE', 'OVERSTOCK']

export const parseInventoryStatusFilter = (value: unknown): InventoryStatusFilter | undefined =>
  INVENTORY_STATUS_FILTERS.includes(value as InventoryStatusFilter) ? value as InventoryStatusFilter : undefined

const count = (value: unknown): number => {
  const number = Number(value)

  return Number.isFinite(number) ? Math.trunc(number) : 0
}
const isManaged = (item: StockSnapshot): boolean =>
  !(item.manageStock === false || (item.manageStock as unknown) === 0 || (item.manageStock as unknown) === '0')

/**
 * Estado con `reserved` unidades comprometidas. Con 0 coincide con `resolveStockStatus`
 * (lo físico), que es lo que el SQL agregado clasifica para las filas sin reservas.
 */
export const resolveSellableStatus = (item: StockSnapshot, reserved: number, storeThreshold: number): StockStatus => {
  if (!isManaged(item)) return 'UNMANAGED'
  const physical = Math.max(0, count(item.stock))
  const sellable = Math.max(0, physical - Math.max(0, count(reserved)))

  if (sellable <= 0) return 'OUT_OF_STOCK'
  if (sellable <= effectiveLowStockMin(item.minStock, storeThreshold)) return 'LOW_STOCK'
  const max = item.maxStock === null || item.maxStock === undefined || item.maxStock === '' ? null : Number(item.maxStock)

  if (max !== null && Number.isFinite(max) && max > 0 && physical > max) return 'OVERSTOCK'

  return 'AVAILABLE'
}

const BUCKET: Record<StockStatus, keyof InventorySummary | null> = {
  UNMANAGED: null,
  OUT_OF_STOCK: 'outOfStock',
  LOW_STOCK: 'lowStock',
  AVAILABLE: 'available',
  OVERSTOCK: 'overStock'
}

/**
 * Corrige el agregado físico con las filas que tienen reservas activas: cada una sale del estado
 * físico y entra en el vendible. Exacto y acotado por las reservas activas (mesas abiertas), no
 * por el tamaño del catálogo.
 */
export const applyReservations = (
  physical: InventorySummary,
  reservedRows: ReadonlyArray<StockSnapshot & { pId: string }>,
  reservedById: ReadonlyMap<string, number>,
  storeThreshold: number
): InventorySummary => {
  const summary = { ...physical }

  for (const row of reservedRows) {
    const reserved = reservedById.get(row.pId) ?? 0

    if (reserved <= 0) continue
    const before = BUCKET[resolveSellableStatus(row, 0, storeThreshold)]
    const after = BUCKET[resolveSellableStatus(row, reserved, storeThreshold)]

    if (before === after) continue
    if (before) summary[before] -= 1
    if (after) summary[after] += 1
  }

  return summary
}

/** Ids reservados cuyo estado vendible coincide con el filtro (el resto se clasifica en SQL). */
export const reservedMatching = (
  filter: InventoryStatusFilter,
  reservedRows: ReadonlyArray<StockSnapshot & { pId: string }>,
  reservedById: ReadonlyMap<string, number>,
  storeThreshold: number
): string[] => reservedRows
  .filter(row => {
    const status = resolveSellableStatus(row, reservedById.get(row.pId) ?? 0, storeThreshold)

    return filter === 'MANAGED' ? status !== 'UNMANAGED' : status === filter
  })
  .map(row => row.pId)

export const toInventorySummary = (row: Record<string, unknown> | undefined): InventorySummary => ({
  total: count(row?.total),
  managed: count(row?.managed),
  unmanaged: count(row?.unmanaged),
  available: count(row?.available),
  lowStock: count(row?.lowStock),
  outOfStock: count(row?.outOfStock),
  overStock: count(row?.overStock),
  stockValue: Math.round((Number(row?.stockValue) || 0) * 100) / 100
})
