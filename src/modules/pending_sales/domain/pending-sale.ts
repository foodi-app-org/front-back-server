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
 * espera). Al retomarla se liberan (el carrito activo del POS no reserva y la
 * venta valida stock real); al devolverla a la espera se apartan de nuevo.
 * Cancelar o eliminar libera; cobrar consume.
 */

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
  | 'CLOSED'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  /** OWN scope: the order is handled by another employee (needs orders.read_all). */
  | 'FORBIDDEN'

export class PendingSaleError extends Error {
  constructor (readonly code: PendingSaleErrorCode, message: string) {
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
  try {
    const parsed: unknown = JSON.parse(snapshot)
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object')
  } catch {
    throw new PendingSaleError('INVALID_INPUT', 'El carrito de la orden no es válido.')
  }

  return {
    id: String(input.id),
    ticket: String(input.ticket),
    reference: clean(input.reference, MAX_REFERENCE_LENGTH),
    customerName: clean(input.customerName, 150),
    customerPhone: clean(input.customerPhone, 40),
    customerDocument: clean(input.customerDocument, 40),
    itemsSummary: clean(input.itemsSummary, 500) ?? '',
    itemCount,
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
    const product = (raw ?? {}) as { pId?: unknown, ProQuantity?: unknown, dataExtra?: unknown[] }
    const pId = typeof product.pId === 'string' ? product.pId : ''
    const quantity = positiveInt(product.ProQuantity)
    if (!pId || quantity === 0) continue
    const extras = (Array.isArray(product.dataExtra) ? product.dataExtra : [])
      .map(extra => extra as { exPid?: unknown, quantity?: unknown })
      .filter(extra => typeof extra.exPid === 'string' && positiveInt(extra.quantity) > 0)
      .map(extra => ({ exPid: String(extra.exPid), quantity: positiveInt(extra.quantity) }))
    lines.push({ pId, quantity, extras })
  }
  return lines
}
