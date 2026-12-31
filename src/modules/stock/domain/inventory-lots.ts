/**
 * Procedencia de las existencias. El costo contable sigue siendo el promedio móvil (`inventory_valuation`): el lote
 * conserva de dónde salió cada unidad y cuánto costó al entrar, y nunca decide el costo de una venta.
 * - PRODUCTION: la preparó el negocio; PURCHASE: recepción de un proveedor; OPENING: inventario inicial declarado;
 * - COUNT: sobrante de conteo; RETURN: devolución cuyo lote original no se conoce;
 * - LEGACY: existencia sin origen registrado (anterior a los lotes o de una vía que no lo informa).
 */
export const LOT_ORIGINS = ['PRODUCTION', 'PURCHASE', 'OPENING', 'COUNT', 'RETURN', 'LEGACY'] as const
export type LotOrigin = typeof LOT_ORIGINS[number]

/** Nombre del origen para el comercio (informes exportados). Mismos textos que la pantalla. */
export const LOT_ORIGIN_LABELS: Readonly<Record<LotOrigin, string>> = Object.freeze({
  PRODUCTION: 'Preparado por ti',
  PURCHASE: 'Comprado a un proveedor',
  OPENING: 'Inventario inicial',
  COUNT: 'Sobrante de conteo',
  RETURN: 'Devolución de un cliente',
  LEGACY: 'Sin origen registrado'
})

/** Grupo que se le muestra al comercio: propio, proveedor u otros. */
export type LotGroup = 'OWN' | 'SUPPLIER' | 'OTHER'
export const lotGroupOf = (origin: LotOrigin): LotGroup => origin === 'PRODUCTION' ? 'OWN' : origin === 'PURCHASE' ? 'SUPPLIER' : 'OTHER'

export class InventoryLotError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'InventoryLotError'
  }
}

export interface LotState {
  id: string
  qtyOnHand: number
  /** Unidades apartadas de la venta por daño, vencimiento o revisión; siempre ≤ qtyOnHand. */
  blockedQty: number
  /** Asignadas a cuentas abiertas o pedidos en espera (vivas). */
  reservedQty?: number
  /** De las anteriores, las que alguien eligió: no se mueven a otro lote para atender otra elección. */
  pinnedQty?: number
}

export interface LotTake { lotId: string, qty: number, blocked: number }

/** Vendible hoy para cualquiera: ni apartado ni asignado a una cuenta. */
export const freeOf = (lot: LotState): number => Math.max(0, lot.qtyOnHand - lot.blockedQty - (lot.reservedQty ?? 0))
/** Lo que puede tomar quien elige el origen: desplaza asignaciones automáticas, nunca otra elección. */
export const choosableOf = (lot: LotState): number => Math.max(0, lot.qtyOnHand - lot.blockedQty - (lot.pinnedQty ?? 0))

export interface LotExitOptions {
  /** Lotes elegidos (o el de la recepción que se devuelve): van primero, en orden de entrada. */
  preferred?: readonly string[]
  /** Una merma o devolución saca primero lo apartado de los lotes elegidos, y el de los demás si no queda nada más; una venta, nunca. */
  fromBlocked?: boolean
  /** Unidades que la cuenta que se cobra ya tenía asignadas por lote. */
  own?: ReadonlyMap<string, number>
}

/**
 * Reparto de una salida (`lots` llega del más antiguo al más reciente): lo elegido, lo que la cuenta tenía asignado y
 * después lo libre por orden de entrada. Lo asignado a otras cuentas y, salvo en una venta, lo apartado solo salen si no
 * queda nada más: la existencia física ya bajó y el lote debe reflejarlo.
 * @returns Tomas por lote y las unidades que ningún lote cubre.
 */
export const planLotExit = (lots: readonly LotState[], qty: number, { preferred = [], fromBlocked = true, own }: LotExitOptions = {}): { takes: LotTake[], missing: number } => {
  const takes = new Map<string, LotTake>()
  let pending = qty
  const taken = (lot: LotState, blocked: boolean): number => { const t = takes.get(lot.id)

 return t ? (blocked ? t.blocked : t.qty - t.blocked) : 0 }
  /** Toma hasta que lo sacado del lote (apartado o no) llegue a `limit`. */
  const take = (lot: LotState, limit: number, blocked = false): void => {
    const amount = Math.min(pending, limit - taken(lot, blocked))

    if (amount <= 0) return
    const current = takes.get(lot.id) ?? { lotId: lot.id, qty: 0, blocked: 0 }

    takes.set(lot.id, { ...current, qty: current.qty + amount, blocked: current.blocked + (blocked ? amount : 0) })
    pending -= amount
  }
  const sellable = (lot: LotState): number => Math.max(0, lot.qtyOnHand - lot.blockedQty)
  const ownOf = (lot: LotState): number => Math.min(sellable(lot), own?.get(lot.id) ?? 0)
  const chosen = lots.filter(lot => preferred.includes(lot.id))
  const rest = lots.filter(lot => !preferred.includes(lot.id))

  if (fromBlocked) for (const lot of chosen) take(lot, lot.blockedQty, true)
  for (const lot of chosen) take(lot, ownOf(lot))
  for (const lot of chosen) take(lot, freeOf(lot))
  for (const lot of chosen) take(lot, choosableOf(lot))
  // La merma de un lote es de ese lote, aunque una cuenta lo haya elegido: esa cuenta pasa después a otro.
  if (fromBlocked) for (const lot of chosen) take(lot, sellable(lot))
  for (const lot of rest) take(lot, ownOf(lot))
  for (const lot of rest) take(lot, freeOf(lot))
  for (const lot of rest) take(lot, sellable(lot))
  if (fromBlocked) for (const lot of rest) take(lot, lot.blockedQty, true)

  return { takes: [...takes.values()], missing: pending }
}

export interface LotAllocation { lotId: string, qty: number, pinned: boolean }
export interface LotReservation { id: string, outstanding: number, allocations: readonly LotAllocation[] }

/**
 * Asignación por lote de las reservas vivas (`reservations` llega de la más antigua a la más reciente). Conserva lo que
 * aún cabe, primero lo elegido; lo que quedó corto se completa por orden de entrada con lo libre. Garantiza que en cada
 * lote asignado + apartado ≤ existencias y que una reserva solo queda incompleta si no hay unidades libres.
 */
export const settleAllocations = (lots: ReadonlyArray<LotState & { expired?: boolean }>, reservations: readonly LotReservation[]): Map<string, LotAllocation[]> => {
  const room = new Map(lots.map(lot => [lot.id, Math.max(0, lot.qtyOnHand - lot.blockedQty)]))
  const left = new Map(reservations.map(item => [item.id, item.outstanding]))
  const result = new Map<string, LotAllocation[]>(reservations.map(item => [item.id, []]))
  const give = (id: string, lotId: string, wanted: number, pinned: boolean): void => {
    const qty = Math.min(wanted, room.get(lotId) ?? 0, left.get(id) ?? 0)

    if (qty <= 0) return
    const list = result.get(id)!
    const current = list.find(item => item.lotId === lotId)

    if (current) { current.qty += qty; current.pinned ||= pinned } else list.push({ lotId, qty, pinned })
    room.set(lotId, room.get(lotId)! - qty)
    left.set(id, left.get(id)! - qty)
  }

  for (const pinned of [true, false]) {
    for (const item of reservations) for (const own of item.allocations) if (own.pinned === pinned) give(item.id, own.lotId, own.qty, pinned)
  }
  // Lo vencido no se asigna de nuevo; lo que una cuenta ya tenía se respeta (se sirvió antes de vencer).
  for (const item of reservations) for (const lot of lots) if (!lot.expired) give(item.id, lot.id, left.get(item.id)!, false)

  return result
}

/**
 * Origen que quien vende eligió, en un solo texto que viaja con la línea: `LOT:<id>`, `SUPPLIER:<proveedor>` o
 * `GROUP:OWN | GROUP:SUPPLIER | GROUP:OTHER`. Vacío = orden de entrada.
 */
export const STOCK_ORIGIN_PATTERN = /^(?:LOT:[\w-]{1,36}|SUPPLIER:[\w-]{1,36}|GROUP:(?:OWN|SUPPLIER|OTHER))$/
export const parseStockOrigin = (value: unknown): string | null => {
  if (value === null || value === undefined) return null
  // Lo que no es texto se rechaza: ignorarlo vendería por orden de entrada algo que alguien sí eligió.
  const text = typeof value === 'string' ? value.trim() : 'no-text'

  if (text === '') return null
  if (!STOCK_ORIGIN_PATTERN.test(text)) throw new InventoryLotError('INVENTORY_LOT_ORIGIN_INVALID', 'El origen elegido no es válido')

  return text
}
export const matchesOrigin = (lot: { id: string, origin: LotOrigin, thirdPartyId: string | null }, choice: string): boolean => {
  const [kind, value] = choice.split(':')

  if (kind === 'LOT') return lot.id === value

  return kind === 'SUPPLIER' ? lot.thirdPartyId === value : lotGroupOf(lot.origin) === value
}

const ORIGIN_KINDS = ['LOT', 'SUPPLIER', 'GROUP']

/**
 * De lo más concreto a lo más amplio. Un lote es de un solo proveedor y de un solo grupo: atender en este orden nunca le
 * quita a una elección lo que otra más amplia podía tomar en otro lote.
 */
export const originRank = (choice: string): number => ORIGIN_KINDS.indexOf(choice.split(':')[0])

export interface OriginLot extends LotState { origin: LotOrigin, thirdPartyId: string | null, expired?: boolean }
/** Unidades que pide una línea de la venta; `stockOrigin` null = orden de entrada. */
export interface OriginDemand { quantity: number, stockOrigin: string | null }
export interface SaleExitOptions {
  stockOrigin?: string | null
  /** Lo que piden las demás líneas de la venta que aún faltan. */
  pending?: readonly OriginDemand[]
  /** Asignado por lote a la cuenta que se cobra. */
  own?: ReadonlyMap<string, number>
  /** Por elección, unidades que la cuenta ya había pedido así y una merma pasó a otro lote (`lostChoices`). */
  lost?: ReadonlyMap<string, number>
}

/** Lo que una cuenta pidió de cada origen y ya no tiene fijado en él: la merma del lote lo pasó a otro (N11). */
export const lostChoices = (ordered: readonly OriginDemand[], lots: readonly OriginLot[], pinned: ReadonlyMap<string, number>): Map<string, number> => {
  const lost = new Map<string, number>()
  const left = new Map(pinned)
  const choices = ordered.flatMap(item => item.stockOrigin === null ? [] : [{ quantity: item.quantity, choice: item.stockOrigin }])

  for (const { quantity, choice } of choices.sort((a, b) => originRank(a.choice) - originRank(b.choice))) {
    let missing = quantity

    for (const lot of lots) {
      if (!matchesOrigin(lot, choice)) continue
      const amount = Math.min(missing, left.get(lot.id) ?? 0)

      left.set(lot.id, (left.get(lot.id) ?? 0) - amount)
      missing -= amount
    }
    if (missing > 0) lost.set(choice, (lost.get(choice) ?? 0) + missing)
  }

  return lost
}

/**
 * Salida de una línea de venta. Se planea la venta completa (la línea y las que faltan) en un orden que no depende del
 * carrito: 1) cada elección toma de su origen; 2) lo que la cuenta ya había pedido así y la merma del lote pasó a otro
 * (N11) sale de lo que tiene asignado allí y ninguna otra línea necesita, nunca más; 3) lo que nadie eligió, por orden de
 * entrada. De un lote vencido solo sale lo que la cuenta ya tenía asignado (N10); lo apartado, nunca.
 * @returns El reparto de la línea, si la elección se cubre, cuántas unidades tiene para ella el origen elegido, y lo usado de lo propio y de lo movido.
 */
export const planSaleExit = (stored: readonly OriginLot[], qty: number, { stockOrigin = null, pending = [], own = new Map(), lost = new Map() }: SaleExitOptions = {}): { takes: LotTake[], missing: number, covered: boolean, chosenQty: number, ownUsed: Map<string, number>, movedQty: number } => {
  const add = (map: Map<string, number>, id: string, amount: number): void => { map.set(id, (map.get(id) ?? 0) + amount) }
  const sum = (values: Iterable<number>): number => [...values].reduce((total, value) => total + value, 0)
  let lots = stored.map(lot => lot.expired ? { ...lot, blockedQty: Math.max(lot.blockedQty, lot.qtyOnHand - (own.get(lot.id) ?? 0)), reservedQty: 0, pinnedQty: 0 } : lot)
  const ownLeft = new Map(lots.map(lot => [lot.id, Math.min(own.get(lot.id) ?? 0, Math.max(0, lot.qtyOnHand - lot.blockedQty))]))
  const lostLeft = new Map(lost)
  const lines = [...pending, { quantity: qty, stockOrigin }].map(item => ({ ...item, left: item.quantity, taken: new Map<string, number>(), ownUsed: new Map<string, number>(), chosenQty: 0, movedQty: 0 }))
  const line = lines[lines.length - 1]

  type Line = typeof line
  const give = (to: Line, lotId: string, amount: number): void => {
    const mine = Math.min(amount, ownLeft.get(lotId)!)

    lots = lots.map(lot => lot.id === lotId ? { ...lot, qtyOnHand: lot.qtyOnHand - amount } : lot)
    add(ownLeft, lotId, -mine)
    add(to.ownUsed, lotId, mine)
    add(to.taken, lotId, amount)
    to.left -= amount
  }
  const exit = (to: Line, from: readonly OriginLot[], preferred: string[]): void => {
    for (const take of planLotExit(from, to.left, { preferred, fromBlocked: false, own: ownLeft }).takes) give(to, take.lotId, take.qty)
  }
  const automatic = lines.filter(item => item.stockOrigin === null).sort((a, b) => a.quantity - b.quantity)
  const chosen = lines.flatMap(item => item.stockOrigin === null ? [] : [{ item, choice: item.stockOrigin }])
    .sort((a, b) => originRank(a.choice) - originRank(b.choice) || (a.choice < b.choice ? -1 : a.choice > b.choice ? 1 : a.item.quantity - b.item.quantity))

  for (const { item, choice } of chosen) {
    const from = lots.filter(lot => matchesOrigin(lot, choice))

    item.chosenQty = sum(from.map(choosableOf))
    exit(item, from, from.map(lot => lot.id))
  }
  // Lo asignado alcanza primero para las líneas sin elección: lo de otra línea no sirve de sustituto.
  let spare = sum(ownLeft.values()) - sum(automatic.map(item => item.quantity))

  for (const { item, choice } of chosen) {
    for (const lot of lots) {
      const amount = Math.min(item.left, spare, lostLeft.get(choice) ?? 0, ownLeft.get(lot.id)!)

      if (amount <= 0 || matchesOrigin(lot, choice)) continue
      give(item, lot.id, amount)
      add(lostLeft, choice, -amount)
      item.movedQty += amount
      spare -= amount
    }
  }
  for (const item of automatic) exit(item, lots, [])

  return {
    takes: [...line.taken].map(([lotId, amount]) => ({ lotId, qty: amount, blocked: 0 })), missing: line.left,
    covered: stockOrigin === null || line.left === 0, chosenQty: line.chosenQty, ownUsed: line.ownUsed, movedQty: line.movedQty
  }
}

/**
 * Reintegro a los lotes de los que salió la venta. `sold` es lo pendiente de reintegrar por lote, en orden de salida:
 * se devuelve primero a lo último que salió. Lo que no se puede atribuir queda en `unknown` (nunca se adivina el lote).
 */
export const planLotReturn = (sold: ReadonlyArray<{ lotId: string, qty: number }>, qty: number): { gives: Array<{ lotId: string, qty: number }>, unknown: number } => {
  const gives: Array<{ lotId: string, qty: number }> = []
  let pending = qty

  for (const item of [...sold].reverse()) {
    const amount = Math.min(pending, Math.max(0, item.qty))

    if (amount > 0) { gives.push({ lotId: item.lotId, qty: amount }); pending -= amount }
  }

  return { gives, unknown: pending }
}

/** Origen de una entrada según su documento; lo que no lo informa queda como LEGACY, sin inventarlo. */
export const lotOriginOf = (sourceType: string | null, meta: Record<string, unknown>): LotOrigin => {
  if (sourceType === 'GOODS_RECEIPT') return 'PURCHASE'
  if (sourceType === 'INVENTORY_ENTRY' && (meta.origin === 'PRODUCTION' || meta.origin === 'COUNT' || meta.origin === 'OPENING')) return meta.origin
  if (sourceType === 'INVENTORY_VALUATION' || meta.initial === true) return 'OPENING'
  if (sourceType === 'REFUND') return 'RETURN'

  return 'LEGACY'
}
