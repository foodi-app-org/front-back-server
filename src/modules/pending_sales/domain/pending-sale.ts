/**
 * Venta en espera ("parked sale") del POS.
 *
 * No es una venta: no toca stock, caja ni contabilidad. Guarda una copia del
 * carrito para retomarla después en cualquier dispositivo del comercio.
 *
 * Ciclo de vida:
 *   PENDING ──claim──▶ IN_PROGRESS ──save──▶ PENDING
 *      │                    │
 *      │                    ├──sale──▶ COMPLETED (en la transacción de la venta)
 *      └──────cancel────────┴────────▶ CANCELLED
 *
 * `claim` es atómico: dos cajeros no pueden retomar la misma orden. Una orden
 * IN_PROGRESS abandonada (pestaña cerrada) se puede tomar tras STALE_CLAIM_MS.
 *
 * Stock: PENDING aparta sus unidades (otros no pueden venderlas ni ponerlas en
 * espera) y al retomarla las conserva hasta que se cobre, se cancele o se vuelva
 * a guardar, que reemplaza lo apartado.
 * Cancelar o eliminar libera; cobrar consume.
 */
import { parseStockOrigin } from '@modules/stock/domain/inventory-lots'

export type PendingSaleStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

export const ACTIVE_STATUSES: readonly PendingSaleStatus[] = ['PENDING', 'IN_PROGRESS']
export const CLOSED_STATUSES: readonly PendingSaleStatus[] = ['COMPLETED', 'CANCELLED']

/** Una orden en curso sin actividad por este tiempo se considera abandonada. */
export const STALE_CLAIM_MS = 30 * 60 * 1000
/** Límite del carrito serializado (protege la base y la red). */
export const MAX_SNAPSHOT_BYTES = 256 * 1024
export const MAX_REFERENCE_LENGTH = 120

export interface PendingSale {
  id: string
  idStore: string
  ticket: string
  status: PendingSaleStatus
  reference: string | null
  customerName: string | null
  customerPhone: string | null
  customerDocument: string | null
  /** Nombres de producto para buscar sin parsear el snapshot. */
  itemsSummary: string
  itemCount: number
  /** Decimal exacto como texto (moneda de la tienda). */
  total: string
  /** Carrito completo serializado (JSON) tal como lo restaura el POS. */
  snapshot: string
  version: number
  createdBy: string
  updatedBy: string
  claimedBy: string | null
  saleReference: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export interface SavePendingSaleInput {
  id: string
  ticket: string
  reference?: string | null
  customerName?: string | null
  customerPhone?: string | null
  customerDocument?: string | null
  itemsSummary?: string | null
  itemCount: number
  total: string | number
  snapshot: string
  /** Versión editada por el cliente (concurrencia optimista). */
  expectedVersion?: number | null
}

export type PendingSaleErrorCode =
  | 'LICENSE_REQUIRED'
  | 'SALE_DISCOUNT_FORBIDDEN'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'LOCKED'
  | 'CHARGING'
  | 'CLOSED'
  /** Otra venta ya cobró la orden: nunca es seguro cobrar el mismo carrito como venta nueva sin confirmarlo. */
  | 'ALREADY_CHARGED'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  /** OWN scope: the order is handled by another employee (needs orders.read_all). */
  | 'FORBIDDEN'

export class PendingSaleError extends Error {
  constructor (readonly code: PendingSaleErrorCode, message: string, readonly saleReference: string | null = null) {
    super(message)
    this.name = 'PendingSaleError'
  }
}

/** También es el `sessionId` de sus reservas de inventario (máx. 36). */
const ID = /^[A-Za-z0-9_-]{6,36}$/
const TICKET = /^[A-Za-z0-9-]{3,40}$/
const DECIMAL = /^\d{1,13}(\.\d{1,2})?$/
const clean = (value: unknown, max: number): string | null => {
  if (value === null || value === undefined) return null
  const text = String(value).trim().slice(0, max)

  return text === '' ? null : text
}

/**
 * D-12 (R1): cortesías y descuento global guardados en el carrito (`products[].free`, `discountType`,
 * `discountPercent` / `discountAmount`, como los serializa usePendingOrders). Snapshot ilegible → nada.
 * @param snapshot Carrito serializado.
 * @returns Si hay cortesía y el descuento declarado (null si no hay o es 0).
 */
export const snapshotDiscount = (snapshot: string): { hasFree: boolean, discount: { type: 'PERCENT' | 'AMOUNT', value: number } | null } => {
  let parsed: { products?: unknown, discountType?: unknown, discountPercent?: unknown, discountAmount?: unknown } | null = null

  try { parsed = JSON.parse(snapshot) } catch { return { hasFree: false, discount: null } }
  const products = Array.isArray(parsed?.products) ? parsed.products as Array<{ free?: unknown } | null> : []
  const hasFree = products.some(item => item?.free === true)
  const type = String(parsed?.discountType ?? 'PERCENT').toUpperCase() === 'AMOUNT' ? 'AMOUNT' : 'PERCENT'
  const value = Number(type === 'AMOUNT' ? parsed?.discountAmount : parsed?.discountPercent)

  return { hasFree, discount: Number.isFinite(value) && value > 0 ? { type, value } : null }
}

/**
 * Una cantidad 0, negativa o decimal no se podría apartar: guardarla dejaría la orden sin esas unidades en
 * silencio. Los adicionales sin elegir viajan con cantidad 0 (o sin ella): esos sí son válidos.
 * @param cart Carrito ya leído.
 */
const assertCartQuantities = (cart: unknown): void => {
  const products = (cart as { products?: unknown }).products

  if (!Array.isArray(products)) return
  for (const raw of products) {
    const product = (raw ?? {}) as { pName?: unknown, ProQuantity?: unknown, dataExtra?: unknown }
    const name = typeof product.pName === 'string' && product.pName.trim() ? `«${product.pName.trim().slice(0, 80)}»` : 'un producto'

    if (positiveInt(product.ProQuantity) === 0) {
      throw new PendingSaleError('INVALID_INPUT', `La cantidad de ${name} debe ser un número entero mayor que cero.`)
    }
    for (const extra of Array.isArray(product.dataExtra) ? product.dataExtra as Array<{ quantity?: unknown } | null> : []) {
      if (Number(extra?.quantity ?? 0) !== 0 && positiveInt(extra?.quantity) === 0) {
        throw new PendingSaleError('INVALID_INPUT', `La cantidad de un adicional de ${name} debe ser un número entero mayor que cero.`)
      }
    }
  }
}
/**
 * El total de la lista debe salir del carrito: importe neto de cada línea (`ProPrice`) y de sus adicionales
 * (`newExtraPrice`), más el impuesto que se suma aparte (`taxAdded`). Un equipo anterior no envía ese impuesto:
 * ahí solo se exige que el total no sea menor. Un carrito sin precios unitarios (formato antiguo) no se compara.
 * El cobro no usa este total: la venta recalcula con el catálogo.
 * @param cart Carrito ya leído.
 * @param total Total declarado, decimal.
 */
const assertCartTotal = (cart: unknown, total: string): void => {
  const { products, taxAdded } = cart as { products?: unknown, taxAdded?: unknown }

  if (!Array.isArray(products) || products.length === 0) return
  const amounts: unknown[] = []

  for (const product of products as Array<{ unitPrice?: unknown, ProPrice?: unknown, dataExtra?: unknown } | null>) {
    if (product?.unitPrice == null) return
    amounts.push(product.ProPrice)
    for (const extra of Array.isArray(product.dataExtra) ? product.dataExtra as Array<{ quantity?: unknown, newExtraPrice?: unknown } | null> : []) {
      if (Number(extra?.quantity ?? 0) > 0) amounts.push(extra?.newExtraPrice)
    }
  }
  const cents = (value: unknown): bigint => {
    const amount = Number(value)

    if (!Number.isFinite(amount) || amount < 0 || amount > 1e13) throw new PendingSaleError('INVALID_INPUT', 'El carrito tiene un importe que no es válido.')

    return BigInt(Math.round(amount * 100))
  }
  const net = amounts.reduce<bigint>((sum, value) => sum + cents(value), BigInt(0))
  const [whole, fraction = ''] = total.split('.')
  const declared = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, '0'))
  // Un centavo por importe: cada línea del carrito ya viene redondeada.
  const tolerance = BigInt(amounts.length)
  const difference = declared - net - (taxAdded == null ? BigInt(0) : cents(taxAdded))

  if (difference < -tolerance || (taxAdded != null && difference > tolerance)) {
    throw new PendingSaleError('INVALID_INPUT', 'El total de la orden no coincide con sus productos. Revisa el carrito y vuelve a guardarla.')
  }
}

/**
 * Valida y normaliza lo que manda el cliente. Lanza PendingSaleError con un
 * mensaje claro para el cajero.
 * @param input Datos crudos.
 * @returns Entrada lista para persistir.
 */
export const normalizeSaveInput = (input: SavePendingSaleInput): Required<Omit<SavePendingSaleInput, 'expectedVersion'>> & { total: string } => {
  if (!ID.test(String(input?.id ?? ''))) throw new PendingSaleError('INVALID_INPUT', 'La orden no tiene un identificador válido.')
  if (!TICKET.test(String(input.ticket ?? ''))) throw new PendingSaleError('INVALID_INPUT', 'El ticket de la orden no es válido.')

  const total = String(input.total ?? '').trim()

  if (!DECIMAL.test(total)) throw new PendingSaleError('INVALID_INPUT', 'El total de la orden no es válido.')

  const itemCount = Number(input.itemCount)

  if (!Number.isInteger(itemCount) || itemCount < 1) {
    throw new PendingSaleError('INVALID_INPUT', 'No puedes enviar una venta vacía a la lista de espera.')
  }

  const snapshot = String(input.snapshot ?? '')

  if (Buffer.byteLength(snapshot, 'utf8') > MAX_SNAPSHOT_BYTES) {
    throw new PendingSaleError('INVALID_INPUT', 'La orden es demasiado grande para guardarse en espera.')
  }
  let cart: unknown

  try {
    cart = JSON.parse(snapshot)
    if (!cart || typeof cart !== 'object') throw new Error('not an object')
  } catch {
    throw new PendingSaleError('INVALID_INPUT', 'El carrito de la orden no es válido.')
  }
  assertCartQuantities(cart)
  assertCartTotal(cart, total)
  const products = (cart as { products?: unknown }).products

  return {
    id: String(input.id),
    ticket: String(input.ticket),
    reference: clean(input.reference, MAX_REFERENCE_LENGTH),
    customerName: clean(input.customerName, 150),
    customerPhone: clean(input.customerPhone, 40),
    customerDocument: clean(input.customerDocument, 40),
    itemsSummary: clean(input.itemsSummary, 500) ?? '',
    // La lista muestra cuántos productos tiene la orden: se cuenta el carrito, no lo que diga el equipo.
    itemCount: Array.isArray(products) && products.length > 0 ? products.length : itemCount,
    total,
    snapshot
  }
}

/**
 * ¿Puede `actorId` tomar (retomar) la orden ahora?
 * @param sale Orden actual.
 * @param actorId Usuario que la quiere retomar.
 * @param now Momento actual (inyectable para tests).
 * @returns true si puede tomarla.
 */
export const canClaim = (sale: PendingSale, actorId: string, now = Date.now()): boolean => {
  if (sale.status === 'PENDING') return true
  if (sale.status !== 'IN_PROGRESS') return false
  if (sale.claimedBy === actorId) return true

  return now - new Date(sale.updatedAt).getTime() >= STALE_CLAIM_MS
}

/**
 * Lanza si la orden ya no admite cambios (completada o cancelada) o si otro
 * cajero la tiene en curso.
 * @param sale Orden actual.
 * @param actorId Usuario que escribe.
 * @param now Momento actual.
 */
export const assertWritable = (sale: PendingSale, actorId: string, now = Date.now()): void => {
  if (CLOSED_STATUSES.includes(sale.status)) {
    throw new PendingSaleError('CLOSED', `La orden ${sale.ticket} ya fue ${sale.status === 'COMPLETED' ? 'cobrada' : 'cancelada'}.`)
  }
  if (sale.status === 'IN_PROGRESS' && !canClaim(sale, actorId, now)) {
    throw new PendingSaleError('LOCKED', `La orden ${sale.ticket} está siendo atendida en otro dispositivo.`)
  }
}

/** Línea a reservar en inventario (producto + adicionales con stock). */
export interface ReservationLine {
  pId: string
  quantity: number
  extras: Array<{ exPid: string, quantity: number }>
  /** Origen de las unidades que eligió quien vende. */
  stockOrigin?: string | null
}

const positiveInt = (value: unknown): number => {
  const parsed = Number(value)

  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Lo que la orden en espera compromete del inventario, leído del carrito:
 * cada producto por su cantidad y cada adicional por la suya (igual que la
 * descuenta la venta al cobrar).
 * @param snapshot Carrito serializado (ya validado como JSON).
 * @returns Líneas a reservar.
 */
export const reservationLines = (snapshot: string): ReservationLine[] => {
  const parsed = JSON.parse(snapshot) as { products?: unknown[] }
  const products = Array.isArray(parsed?.products) ? parsed.products : []
  const lines: ReservationLine[] = []

  for (const raw of products) {
    const product = (raw ?? {}) as { pId?: unknown, stockOrigin?: unknown, ProQuantity?: unknown, dataExtra?: unknown[] }
    const pId = typeof product.pId === 'string' ? product.pId : ''
    const quantity = positiveInt(product.ProQuantity)

    if (!pId || quantity === 0) continue
    const extras = (Array.isArray(product.dataExtra) ? product.dataExtra : [])
      .map(extra => extra as { exPid?: unknown, quantity?: unknown })
      .filter(extra => typeof extra.exPid === 'string' && positiveInt(extra.quantity) > 0)
      .map(extra => ({ exPid: String(extra.exPid), quantity: positiveInt(extra.quantity) }))
    const stockOrigin = parseStockOrigin(product.stockOrigin)

    lines.push({ pId, quantity, extras, ...(stockOrigin ? { stockOrigin } : {}) })
  }

  return lines
}

/** Productos (con su cantidad) de un pedido en espera. Uno ilegible no se puede cobrar: no cuenta. */
export const pendingOrderProducts = (snapshot: unknown): Map<string, number> => {
  const units = new Map<string, number>()

  try {
    for (const line of reservationLines(String(snapshot ?? ''))) units.set(line.pId, (units.get(line.pId) ?? 0) + line.quantity)
  } catch { /* snapshot ilegible */ }

  return units
}
