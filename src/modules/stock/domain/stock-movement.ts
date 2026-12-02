/**
 * Kardex row → what the product screen shows. Pure (tested): the stored types are
 * technical (RESTOCK, DECREMENT, ADJUST…) and the meta carries the real reason.
 */
export interface StockMovementView {
  id: string
  /** ENTRY | SALE | REFUND | ADJUST | OTHER */
  kind: 'ENTRY' | 'SALE' | 'REFUND' | 'ADJUST' | 'OTHER'
  label: string
  delta: number
  reason: string | null
  createdAt: string
}

const parseMeta = (meta: unknown): Record<string, unknown> => {
  if (meta === null || meta === undefined) return {}
  if (typeof meta === 'object') return meta as Record<string, unknown>
  try {
    const parsed = JSON.parse(String(meta))

    return parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const ADJUST_REASONS: Record<string, string> = {
  'manage-stock-enabled': 'Control de inventario activado',
  'manage-stock-disabled': 'Control de inventario desactivado',
  'anomalous-reservations-released': 'Reservas anómalas liberadas',
  'opening-balance': 'Saldo de apertura'
}

/**
 * Describes one kardex row.
 * @param row - stock_history row.
 * @returns Movement for the UI, or null for internal no-op rows.
 */
export const describeStockMovement = (row: { id: unknown; type: unknown; delta: unknown; meta: unknown; createdAt: unknown }): StockMovementView | null => {
  const meta = parseMeta(row.meta)
  const delta = Number(row.delta) || 0
  // Bypassed rows (product without stock control) carry no movement.
  if (meta.bypassed === true && delta === 0) return null
  const type = String(row.type ?? '')
  const createdAt = row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? '')
  const base = { id: String(row.id), delta, createdAt }
  const reason = typeof meta.reason === 'string' ? meta.reason : null

  if (type === 'RESTOCK' && reason === 'SALE_REFUND') return { ...base, kind: 'REFUND', label: 'Devolución', reason: null }
  if (type === 'RESTOCK') return { ...base, kind: 'ENTRY', label: 'Entrada de inventario', reason: meta.initial === true ? 'Stock inicial' : null }
  if (type === 'DECREMENT' || type === 'RESERVE') return { ...base, kind: 'SALE', label: 'Venta', reason: null }
  if (type === 'ADJUST') return { ...base, kind: 'ADJUST', label: 'Ajuste', reason: reason ? (ADJUST_REASONS[reason] ?? reason) : null }

  return { ...base, kind: 'OTHER', label: type || 'Movimiento', reason }
}
