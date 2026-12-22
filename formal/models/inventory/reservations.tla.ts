/**
 * Existencias comprometidas de UNA unidad: dos cuentas de mesa, venta de mostrador, ajustes y entradas.
 *
 * Código real ejecutado: `aggregateRequirements`, `firstShortfall`, `availability`, `outstanding`
 * (stock/domain/inventory-reservation.ts).
 * Transcrito: `InventoryLedger.reserve/releaseItems/consumeSession` (stock/infrastructure/reservations/inventory-ledger.ts),
 * la regla de disponibilidad de `StockService.decrementStock` (stock/service/index.ts) con `takeConsumedUnits`,
 * y `AdjustInventoryUseCase` (stock/application/use-cases/adjust-inventory.usecase.ts).
 * Cada acción es una transacción que bloquea la unidad antes de leer (orden global PRODUCT→EXTRA por id);
 * el cobro de una cuenta consume sus reservas y descuenta en la misma transacción (si falla, revierte todo).
 *
 * Cotas: existencia 0..3 (2 iniciales y hasta 2 entradas más), dos cuentas con una línea de 1 o 2 unidades, `allowNegativeStock` apagado.
 * Fuera del modelo: complementos, traslados entre mesas, pedidos en espera, producto sin control de inventario.
 * El aislamiento real del bloqueo (SQLite IMMEDIATE / Postgres FOR UPDATE) lo cubre `inventory-reservations.integration.test.ts`.
 */
import { aggregateRequirements, availability, firstShortfall, outstanding } from '../../../src/modules/stock/domain/inventory-reservation'

type Tab = 't1' | 't2'
type Status = 'NONE' | 'ACTIVE' | 'CONSUMED' | 'RELEASED'
const MAX_STOCK = 3
const MAX_RECEIVED = 4

let stock = 2
let qty1 = 0
let qty2 = 0
let status1: Status = 'NONE'
let status2: Status = 'NONE'
/** Unidades entregadas por cada vía (conservación). */
let received = 2
let sold = 0
let writtenOff = 0
/** Unidades cobradas de cada cuenta. */
let charged1 = 0
let charged2 = 0
/** Un movimiento distinto del ajuste autorizado dejó más comprometido que existencia. */
let unapprovedShortage = false

const reservedOf = (qty: number, status: Status): number =>
  status === 'ACTIVE' ? outstanding({ quantity: qty, consumedQty: 0, releasedQty: 0 }) : 0
const reserved = (): number => reservedOf(qty1, status1) + reservedOf(qty2, status2)
const shortage = (): number => availability(stock, reserved(), true).shortage
/** Solo el ajuste autorizado puede crear o agrandar un faltante sobre lo comprometido. */
const guard = (before: number): void => { if (shortage() > before) unapprovedShortage = true }

/** `StockService.decrementStock`: disponible para una venta que ya consumió `own` unidades de su cuenta. */
const canDecrement = (quantity: number, own: number, reservedByOthers: number): boolean =>
  quantity <= Math.max(0, stock - reservedByOthers, Math.min(own, stock))

/** Enviar pedido a la cuenta: reserva atómica contra lo disponible. */
export function order (tab: Tab, quantity: 1 | 2) {
  if ((tab === 't1' ? status1 : status2) !== 'NONE') return
  const before = shortage()
  const requirements = aggregateRequirements([{ pId: 'p', quantity }])
  const shortfall = firstShortfall(requirements, new Map([['PRODUCT:p', { onHand: stock, managed: true, name: 'p' }]]), new Map([['PRODUCT:p', reserved()]]))
  if (shortfall) return // InventoryUnavailableError
  if (tab === 't1') { qty1 = quantity; status1 = 'ACTIVE' } else { qty2 = quantity; status2 = 'ACTIVE' }
  guard(before)
}

/** Anular la línea o cancelar la cuenta: libera lo pendiente. */
export function release (tab: Tab) {
  if ((tab === 't1' ? status1 : status2) !== 'ACTIVE') return
  const before = shortage()
  if (tab === 't1') status1 = 'RELEASED'; else status2 = 'RELEASED'
  guard(before)
}

/** Cobrar la cuenta: consume sus reservas y descuenta una sola vez. El reintento de una cuenta cobrada no descuenta. */
export function charge (tab: Tab) {
  const status = tab === 't1' ? status1 : status2
  if (status !== 'ACTIVE') return
  const before = shortage()
  const quantity = tab === 't1' ? qty1 : qty2
  const others = tab === 't1' ? reservedOf(qty2, status2) : reservedOf(qty1, status1)
  if (!canDecrement(quantity, quantity, others)) return // InsufficientStockError revierte también el consumo
  if (tab === 't1') { status1 = 'CONSUMED'; charged1 += quantity } else { status2 = 'CONSUMED'; charged2 += quantity }
  stock -= quantity
  sold += quantity
  guard(before)
}

/** Venta de mostrador: solo de lo disponible. */
export function counterSale (quantity: 1 | 2) {
  const before = shortage()
  if (!canDecrement(quantity, 0, reserved())) return
  stock -= quantity
  sold += quantity
  guard(before)
}

/** Entrada de inventario. */
export function restock () {
  if (stock + 1 > MAX_STOCK || received >= MAX_RECEIVED) return // cota: sin ella entradas y bajas alternan sin fin
  const before = shortage()
  stock += 1
  received += 1
  guard(before)
}

/** Ajuste a la baja: por debajo de lo comprometido solo con `inventory.approve`. */
export function adjust (target: 0 | 1 | 2, canApprove: boolean) {
  if (target >= stock) return // INVENTORY_ONLY_DECREASE
  if (target < reserved() && !canApprove) return // INVENTORY_BELOW_COMMITTED
  writtenOff += stock - target
  stock = target
}

export const stockNeverNegative = () => stock >= 0
/** Cada unidad que entró está en existencia, vendida o dada de baja: nada se descuenta dos veces. */
export const unitsAreConserved = () => stock + sold + writtenOff === received
/** Lo comprometido en mesas nunca lo vende otro canal ni lo reserva otra cuenta. */
export const commitmentsAreProtected = () => !unapprovedShortage
/** Una cuenta se cobra una sola vez y exactamente por lo que reservó. */
export const tabChargedOnceForItsUnits = () => charged1 === (status1 === 'CONSUMED' ? qty1 : 0) && charged2 === (status2 === 'CONSUMED' ? qty2 : 0)
/** Disponible y faltante son coherentes con existencia y comprometido. */
export const availabilityIsConsistent = () => {
  const state = availability(stock, reserved(), true)
  return state.available === Math.max(0, stock - reserved()) && state.available + state.reserved - state.shortage === state.onHand
}
