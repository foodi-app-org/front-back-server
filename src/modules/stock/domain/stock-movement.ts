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

/** Motivos del ajuste que deja el interruptor de control de inventario; los lotes los usan para reponer lo que el apagado vació. */
export const STOCK_SWITCH_ON = 'manage-stock-enabled'
export const STOCK_SWITCH_OFF = 'manage-stock-disabled'
const ADJUST_REASONS: Record<string, string> = {
  [STOCK_SWITCH_ON]: 'Control de inventario activado',
  [STOCK_SWITCH_OFF]: 'Control de inventario desactivado',
  'anomalous-reservations-released': 'Reservas anómalas liberadas',
  'opening-balance': 'Saldo de apertura',
  PURCHASE_RETURN: 'Devolución al proveedor',
  PURCHASE_RECEIPT_REVERSAL: 'Recepción anulada',
  PURCHASE_PRICE_REBATE: 'Rebaja del proveedor'
}
/** Motivo legible: el que escribió la persona, el del código conocido o ninguno; nunca un código interno. */
const adjustReason = (reason: string | null, note: unknown): string | null => {
  if (typeof note === 'string' && note.trim()) return note.trim()
  if (!reason) return null

  return ADJUST_REASONS[reason] ?? (/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(reason) ? null : reason)
}
const ENTRY_ORIGINS: Record<string, string> = {
  COUNT: 'Sobrante de conteo',
  OPENING: 'Inventario inicial',
  PRODUCTION: 'Preparación propia'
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
  if (type === 'RESTOCK' && typeof meta.origin === 'string' && meta.origin in ENTRY_ORIGINS) {
    return { ...base, kind: 'ENTRY', label: ENTRY_ORIGINS[meta.origin], reason: typeof meta.note === 'string' ? meta.note : null }
  }
  if (type === 'RESTOCK') return { ...base, kind: 'ENTRY', label: 'Entrada de inventario', reason: meta.initial === true ? 'Stock inicial' : null }
  if (type === 'DECREMENT' || type === 'RESERVE') return { ...base, kind: 'SALE', label: 'Venta', reason: null }
  if (type === 'ADJUST') return { ...base, kind: 'ADJUST', label: 'Ajuste', reason: adjustReason(reason, meta.note) }

  return { ...base, kind: 'OTHER', label: type || 'Movimiento', reason }
}

export interface StockMovementsMonth {
  month: number
  /** Unidades que entraron (reposición/entrada). */
  entries: number
  /** Unidades vendidas (valor positivo). */
  sales: number
  /** Unidades devueltas al inventario por reembolsos. */
  refunds: number
  /** Efecto neto de los ajustes (con signo). */
  adjustments: number
  /** Efecto neto del mes sobre las existencias (suma de todos los movimientos). */
  net: number
}

const monthIn = (value: string, year: number, timezone: string): number | null => {
  const iso = value.includes('T') ? value : value.replace(' ', 'T').replace(/ ?([+-]\d\d):?(\d\d)$/, '$1:$2')
  const date = new Date(iso)

  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric' }).formatToParts(date)
  const y = Number(parts.find(part => part.type === 'year')?.value)
  const m = Number(parts.find(part => part.type === 'month')?.value)

  return y === year ? m : null
}

/**
 * Movimientos del kardex agregados por mes (zona del negocio) de un año. Pura. Las ventas y entradas se dan
 * en valor absoluto por tipo; los ajustes y el neto conservan el signo, así `net` cuadra con el cambio de stock.
 * @param movements - Movimientos ya interpretados.
 * @param year - Año calendario.
 * @param timezone - Zona IANA del negocio.
 * @returns Doce meses.
 */
export const aggregateMovementsByMonth = (movements: readonly StockMovementView[], year: number, timezone: string): StockMovementsMonth[] => {
  const months: StockMovementsMonth[] = Array.from({ length: 12 }, (_, index) => ({ month: index + 1, entries: 0, sales: 0, refunds: 0, adjustments: 0, net: 0 }))

  for (const movement of movements) {
    const month = monthIn(movement.createdAt, year, timezone)

    if (month === null) continue
    const bucket = months[month - 1]

    bucket.net += movement.delta
    if (movement.kind === 'ENTRY') bucket.entries += Math.abs(movement.delta)
    else if (movement.kind === 'SALE') bucket.sales += Math.abs(movement.delta)
    else if (movement.kind === 'REFUND') bucket.refunds += Math.abs(movement.delta)
    else bucket.adjustments += movement.delta
  }

  return months
}
