/**
 * Cobro con el QR fijo del comercio: dos cajas, dos ventas y dos movimientos en la cuenta de Nequi, con reserva de inventario.
 *
 * Transcrito: `start` (cobro + reserva en una transacción), `confirmManual`, `settle`, `release` (wallet_payments/application/wallet-checkout.service)
 * y las reservas RESERVE / RELEASE / DECREMENT (stock/infrastructure/reservations/inventory-ledger).
 * `see` = una persona mira la cuenta y escribe la referencia de un movimiento: queda en su pantalla y puede enviarla varias veces;
 * `confirm` = una transacción con el cobro bloqueado; `settle` = venta, recibo, consumo de la reserva y cierre en otra. Entre las dos puede morir el proceso.
 *
 * Cotas: dos ventas de una unidad y un peso, dos movimientos de un peso, dos unidades en existencia y una venta ajena que las disputa.
 * Fuera del modelo: abonos y excedentes, cuentas sin referencia obligatoria (allí nada impide que dos personas acrediten el mismo ingreso
 * en dos ventas: se avisa en la configuración), y que alguien declare un ingreso que no vio.
 */
type Sale = 'x' | 'y'
type Move = 'none' | 'm1' | 'm2'
type State = 'NONE' | 'OPEN' | 'COMPLETED' | 'CANCELLED' | 'REVIEW'
const STOCK = 2

let stateX: State = 'NONE'
let stateY: State = 'NONE'
/** Movimiento acreditado a cada cobro. */
let creditX: Move = 'none'
let creditY: Move = 'none'
/** Lo que cada persona tiene escrito en pantalla. */
let typedX: Move = 'none'
let typedY: Move = 'none'
let bank1 = false
let bank2 = false
let stock: 0 | 1 | 2 = STOCK
let reserved = 0
let soldX = 0
let soldY = 0
let soldOther = 0
let oversold = false
/** Tras el cierre no se inician cosas nuevas: hace observable que lo confirmado termina registrado. */
let day: 'OPEN' | 'CLOSED' = 'OPEN'

const stateOf = (sale: Sale): State => sale === 'x' ? stateX : stateY
const setState = (sale: Sale, state: State): void => { if (sale === 'x') stateX = state; else stateY = state }
const creditOf = (sale: Sale): Move => sale === 'x' ? creditX : creditY
const typedOf = (sale: Sale): Move => sale === 'x' ? typedX : typedY
const take = (): void => {
  if (stock === 0) { oversold = true; return }
  stock = stock === 2 ? 1 : 0
}

/** Sin existencias libres no hay cobro. */
export function start (sale: Sale) {
  if (day === 'CLOSED' || stateOf(sale) !== 'NONE' || stock - reserved < 1) return
  setState(sale, 'OPEN')
  reserved += 1
}

export function pay (move: 'm1' | 'm2') {
  if (day === 'CLOSED') return
  if (move === 'm1') bank1 = true
  else bank2 = true
}

export function see (sale: Sale, move: 'm1' | 'm2') {
  if (stateOf(sale) !== 'OPEN' || !(move === 'm1' ? bank1 : bank2)) return
  if (sale === 'x') typedX = move
  else typedY = move
}

/** La referencia se acredita una sola vez en el comercio (índice único); el cobro ya pagado no recibe otra. */
export function confirm (sale: Sale) {
  const move = typedOf(sale)
  if (move === 'none' || stateOf(sale) !== 'OPEN' || creditOf(sale) !== 'none') return
  if (creditX === move || creditY === move) return
  if (sale === 'x') creditX = move
  else creditY = move
}

/**
 * La caja, el proceso de fondo o ambos: el segundo encuentra el cobro cerrado.
 * @fair
 */
export function settle (sale: Sale) {
  if (stateOf(sale) !== 'OPEN' || creditOf(sale) === 'none') return
  setState(sale, 'COMPLETED')
  reserved -= 1
  take()
  if (sale === 'x') soldX += 1
  else soldY += 1
}

/** Con dinero acreditado queda por revisar; sin él, se cancela. En los dos casos la mercancía vuelve a estar libre. */
export function release (sale: Sale) {
  if (stateOf(sale) !== 'OPEN') return
  setState(sale, creditOf(sale) === 'none' ? 'CANCELLED' : 'REVIEW')
  reserved -= 1
}

/** Otra caja vende lo mismo por otro medio: solo lo que no está reservado. */
export function sellOther () {
  if (day === 'CLOSED' || stock - reserved < 1) return
  take()
  soldOther += 1
}

/** @fair */
export function closeDay () { if (day === 'OPEN') day = 'CLOSED' }

export const neverOversold = () => !oversold && reserved <= stock && stock + soldX + soldY + soldOther === STOCK
/** Un movimiento de Nequi paga una sola venta. */
export const oneSalePerMovement = () => creditX === 'none' || creditX !== creditY
export const creditIsRealMoney = () => (creditX !== 'm1' && creditY !== 'm1' || bank1) && (creditX !== 'm2' && creditY !== 'm2' || bank2)
export const soldOnceAndPaid = () => soldX <= 1 && soldY <= 1 && (soldX === 0 || creditX !== 'none') && (soldY === 0 || creditY !== 'none')
/** Dinero acreditado: en la venta o a la vista por revisar, nunca cancelado. */
export const confirmedMoneyIsNeverLost = () => (creditX === 'none' || stateX !== 'CANCELLED') && (creditY === 'none' || stateY !== 'CANCELLED')
/** Solo un cobro abierto retiene mercancía. */
export const noAbandonedReservation = () => reserved === (stateX === 'OPEN' ? 1 : 0) + (stateY === 'OPEN' ? 1 : 0)
/**
 * Lo confirmado termina registrado o por revisar, aunque el proceso muera justo después de confirmar.
 * @eventually
 */
export const confirmedIsFinished = () => day === 'CLOSED' && (creditX === 'none' || stateX !== 'OPEN') && (creditY === 'none' || stateY !== 'OPEN')
