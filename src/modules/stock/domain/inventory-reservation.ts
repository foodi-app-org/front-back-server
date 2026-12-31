/**
 * Inventory reservations: pure rules (no persistence).
 *
 * onHand    = physical units (product/extra `stock`)
 * reserved  = Σ active reservations (quantity − consumed − released)
 * available = max(0, onHand − reserved)   ← what any channel may still sell or reserve
 * shortage  = max(0, reserved − onHand)   ← committed beyond what physically exists
 *
 * Reservations are created when an order is SENT to a table tab (not while a cart
 * is being built), released when its items are voided or the tab is cancelled,
 * moved with the tab on transfers, and consumed when the tab is charged (the sale
 * then decrements `stock` once). Units with manageStock = false are never limited.
 */

export type InventoryUnitType = 'PRODUCT' | 'EXTRA'
export type ReservationStatus = 'ACTIVE' | 'CONSUMED' | 'RELEASED'

export interface InventoryUnitRef { unitType: InventoryUnitType; unitId: string }

export interface InventoryReservation extends InventoryUnitRef {
  reservationId: string
  idStore: string
  sourceType: 'TABLE_SESSION_ITEM'
  sourceId: string
  sessionId: string
  tableId: string
  quantity: number
  consumedQty: number
  releasedQty: number
  status: ReservationStatus
  createdBy: string
  createdAt: string
  updatedAt: string
  version: number
}

export interface Availability {
  onHand: number
  reserved: number
  available: number
  shortage: number
  managed: boolean
}

export const unitKey = (unit: InventoryUnitRef): string => `${unit.unitType}:${unit.unitId}`

/**
 * THE global lock order for inventory units, shared by every writer (sales, table
 * orders, settlements): products before extras, then by id. Same order everywhere
 * ⇒ no lock-order inversion (deadlock) between concurrent transactions.
 */
export const compareUnits = (a: InventoryUnitRef, b: InventoryUnitRef): number =>
  (a.unitType === b.unitType ? 0 : a.unitType === 'PRODUCT' ? -1 : 1) || (a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0)

/** Units that still hold stock: quantity − consumed − released. */
export const outstanding = (reservation: Pick<InventoryReservation, 'quantity' | 'consumedQty' | 'releasedQty'>): number =>
  Math.max(0, reservation.quantity - reservation.consumedQty - reservation.releasedQty)

export function availability (onHand: number, reserved: number, managed: boolean): Availability {
  const stock = Math.max(0, Math.trunc(Number(onHand) || 0))
  const committed = Math.max(0, Math.trunc(Number(reserved) || 0))

  return {
    onHand: stock,
    reserved: committed,
    available: managed ? Math.max(0, stock - committed) : stock,
    shortage: Math.max(0, committed - stock),
    managed
  }
}

/**
 * Requirements of a set of lines grouped per inventory unit, so the same product
 * or a shared extra repeated across lines is validated once, as a whole.
 */
export function aggregateRequirements (lines: ReadonlyArray<{ pId: string; quantity: number; extras?: ReadonlyArray<{ exPid: string; quantity: number }> }>): Array<InventoryUnitRef & { quantity: number }> {
  const totals = new Map<string, InventoryUnitRef & { quantity: number }>()
  const add = (unitType: InventoryUnitType, unitId: string, quantity: number) => {
    if (!(quantity > 0)) return
    const key = `${unitType}:${unitId}`
    const current = totals.get(key)

    totals.set(key, { unitType, unitId, quantity: (current?.quantity ?? 0) + quantity })
  }

  for (const line of lines) {
    add('PRODUCT', line.pId, line.quantity)
    // As in the sale, an extra's quantity is the total for its line.
    for (const extra of line.extras ?? []) add('EXTRA', extra.exPid, extra.quantity)
  }

  // Deterministic order (type, id): every writer locks units in the same order (no deadlocks).
  return Array.from(totals.values()).sort(compareUnits)
}

export interface Shortfall extends InventoryUnitRef { requested: number; onHand: number; reserved: number; available: number; name: string }

/** First unit whose request exceeds what is available (managed units only), or null. */
export function firstShortfall (
  requirements: ReadonlyArray<InventoryUnitRef & { quantity: number }>,
  stock: ReadonlyMap<string, { onHand: number; managed: boolean; name: string }>,
  reserved: ReadonlyMap<string, number>
): Shortfall | null {
  for (const requirement of requirements) {
    const key = unitKey(requirement)
    const row = stock.get(key)

    if (!row) return { ...requirement, requested: requirement.quantity, onHand: 0, reserved: 0, available: 0, name: requirement.unitId }
    if (!row.managed) continue
    const state = availability(row.onHand, reserved.get(key) ?? 0, true)

    if (requirement.quantity > state.available) {
      return { ...requirement, requested: requirement.quantity, onHand: state.onHand, reserved: state.reserved, available: state.available, name: row.name }
    }
  }

  return null
}

/**
 * «Solo hay 5 unidades disponibles de X. Otras 7 están comprometidas en pedidos activos.» `blocked` es la parte de
 * `reserved` apartada por daño o vencimiento: se dice aparte, porque ninguna cuenta la espera.
 */
export function shortfallMessage (shortfall: Pick<Shortfall, 'available' | 'reserved' | 'name'> & { blocked?: number }): string {
  const base = shortfall.available === 0
    ? `${shortfall.name} no tiene unidades disponibles.`
    : `Solo hay ${shortfall.available} ${shortfall.available === 1 ? 'unidad disponible' : 'unidades disponibles'} de ${shortfall.name}.`
  const blocked = Math.max(0, shortfall.blocked ?? 0)
  const accounts = shortfall.reserved - blocked

  return [
    base,
    ...(accounts > 0 ? [`Otras ${accounts} están comprometidas en pedidos activos.`] : []),
    ...(blocked > 0 ? [blocked === 1 ? 'Hay 1 apartada por daño o vencimiento.' : `Hay ${blocked} apartadas por daño o vencimiento.`] : [])
  ].join(' ')
}
