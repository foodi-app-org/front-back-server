/**
 * Cobro con QR verificado: dos QR para una venta de 2 unidades, consultas simultáneas, soltar, cobrar por otra vía, reverso y caídas.
 *
 * Transcrito: `requestQr`, `check` / `applyStatus`, `settle`, `release`, `requestReversal`, `sendReversal` / `withdrawUnpaid`, `closeIfClear`
 * (wallet_payments/application/wallet-checkout.service), `apply` (main/sale-settler) y `assertNotWalletSale` (infrastructure/sale-gate).
 * `pay` = el cliente paga en Nequi; `askDesk` / `askWorker` = Nequi responde y la respuesta queda en memoria; `applyDesk` / `applyWorker` = una transacción local;
 * `settle` = venta y recibos en una transacción; `releasePaid` = soltar un cobro pagado cuya venta no se registró;
 * `sendReverse` / `reverseReply` = consulta previa más envío, y respuesta del reverso. Cada envío tiene su propia respuesta en vuelo:
 * nada en el modelo impide dos a la vez salvo la regla de `requestReversal`, que es lo que se comprueba.
 *
 * El primer QR cobra un abono de 1; el segundo, el saldo que haya al pedirlo. Dos procesos consultan a la vez (caja y proceso de fondo).
 *
 * Cotas: dos QR, dos consultas en vuelo, una respuesta perdida, una caída, dos envíos de reverso (cualquier número de solicitudes).
 * Con dos pérdidas y dos caídas tla 0.0.24 aborta («Division by zero») tras 2,4 millones de estados, sin violación hasta ahí: queda fuera lo que
 * exija dos caídas o dos respuestas perdidas en el mismo cobro. Ninguna propiedad cambió al reducir las cotas.
 * Fuera del modelo: el reloj (vigencia, espera entre consultas; el plazo de `noticeSilence` se supone mayor que los tiempos de red), importes distintos o identificadores reutilizados
 * (pruebas de integración), varias tiendas, resolución manual de incidencias propias de un intento, el cierre de respaldo del barrido y fallos al registrar la venta.
 */
type Status = 'NONE' | 'PENDING' | 'RELEASED' | 'APPROVED' | 'CANCELLED' | 'REVERSAL_REQUIRED' | 'REVERSING' | 'REVERSED' | 'REVIEW'
type Receipt = 'NONE' | 'HELD' | 'APPLIED' | 'REVIEW' | 'REVERSED' | 'RESOLVED'
type Answer = 'NONE' | 'PENDING' | 'PAID' | 'CANCELLED' | 'LOST'
type Qr = 'a' | 'b'
type Slot = 'desk' | 'worker'
const TOTAL = 2
const MAX_LOST = 1
const MAX_CRASHES = 1
const MAX_SENDS = 2

let checkout: 'OPEN' | 'COMPLETED' | 'CANCELLED' | 'REVIEW' = 'OPEN'
let sale: 'NONE' | 'WALLET' | 'CASH' = 'NONE'
let salesRegistered = 0

let statusA: Status = 'NONE'
let statusB: Status = 'NONE'
let amountB = 0
let receiptA: Receipt = 'NONE'
let receiptB: Receipt = 'NONE'
/** Lo que realmente pasó en Nequi. */
let bankA: 'OPEN' | 'PAID' | 'CANCELLED' | 'REFUNDED' = 'OPEN'
let bankB: 'OPEN' | 'PAID' | 'CANCELLED' | 'REFUNDED' = 'OPEN'

/** Respuestas en memoria de cada proceso. */
let deskQr: Qr = 'a'
let deskAnswer: Answer = 'NONE'
let workerQr: Qr = 'a'
let workerAnswer: Answer = 'NONE'

/** Reverso: número del envío vigente guardado antes de la red (0 = sin enviar) e incidencia «sin respuesta» abierta. */
let markA = 0
let markB = 0
let doubtA = false
let doubtB = false
/** Incidencia «sin confirmar» abierta: sobrevive a soltar el QR y la cierra la siguiente respuesta. */
let unconfirmedA = false
let unconfirmedB = false
/** Rechazado: en REVIEW pero todavía consultado (`nextCheckAtMs`). */
let watchA = false
let watchB = false
/** Respuesta en vuelo de cada envío. */
let flight1: 'NONE' | 'DONE' | 'REJECTED' | 'LOST' = 'NONE'
let flight1Qr: Qr = 'a'
let flight2: 'NONE' | 'DONE' | 'REJECTED' | 'LOST' = 'NONE'
let flight2Qr: Qr = 'a'
let sends = 0
let lost = 0
let crashes = 0
/** Tras el cierre no entran pagos ni QR nuevos: hace observable que todo lo anterior termina visto (`@eventually` es «alguna vez»). */
let day: 'OPEN' | 'CLOSED' = 'OPEN'

const statusOf = (qr: Qr): Status => qr === 'a' ? statusA : statusB
const bankOf = (qr: Qr) => qr === 'a' ? bankA : bankB
const setStatus = (qr: Qr, status: Status): void => { if (qr === 'a') statusA = status; else statusB = status }
const setReceipt = (qr: Qr, receipt: Receipt): void => { if (qr === 'a') receiptA = receipt; else receiptB = receipt }
const live = (status: Status): boolean => status === 'PENDING' || status === 'REVERSAL_REQUIRED' || status === 'REVERSING'
const watched = (qr: Qr): boolean => qr === 'a' ? watchA : watchB
const setWatch = (qr: Qr, value: boolean): void => { if (qr === 'a') watchA = value; else watchB = value }
const receiptOf = (qr: Qr): Receipt => qr === 'a' ? receiptA : receiptB
const markOf = (qr: Qr): number => qr === 'a' ? markA : markB
const setMark = (qr: Qr, mark: number): void => { if (qr === 'a') markA = mark; else markB = mark }
const doubtOf = (qr: Qr): boolean => qr === 'a' ? doubtA : doubtB
const setDoubt = (qr: Qr, value: boolean): void => { if (qr === 'a') doubtA = value; else doubtB = value }
const setUnconfirmed = (qr: Qr, value: boolean): void => { if (qr === 'a') unconfirmedA = value; else unconfirmedB = value }
const polled = (qr: Qr): boolean => live(statusOf(qr)) || statusOf(qr) === 'RELEASED' || (statusOf(qr) === 'REVIEW' && watched(qr))
const counts = (receipt: Receipt): boolean => receipt === 'HELD' || receipt === 'APPLIED'
const received = (): number => (counts(receiptA) ? 1 : 0) + (counts(receiptB) ? amountB : 0)

/** El cobro en revisión termina cuando no queda dinero ni intento por resolver. */
const closeIfClear = (): void => {
  if (checkout !== 'REVIEW') return
  if (receiptA === 'HELD' || receiptA === 'REVIEW' || receiptB === 'HELD' || receiptB === 'REVIEW') return
  if (live(statusA) || live(statusB) || statusA === 'REVIEW' || statusB === 'REVIEW') return
  if (unconfirmedA || unconfirmedB) return
  checkout = 'CANCELLED'
}
const cancelled = (qr: Qr): void => {
  setStatus(qr, 'CANCELLED')
  setUnconfirmed(qr, false)
  setWatch(qr, false)
  setDoubt(qr, false)
  if (receiptOf(qr) === 'REVIEW') setReceipt(qr, 'REVERSED')
  closeIfClear()
}

export function requestFirst () {
  if (day === 'CLOSED' || statusA !== 'NONE' || checkout !== 'OPEN') return
  statusA = 'PENDING'
}

/** Índice único de intento vivo por cobro; con un pago en revisión no se pide otro. */
export function requestSecond () {
  if (day === 'CLOSED' || statusA === 'NONE' || statusB !== 'NONE' || checkout !== 'OPEN') return
  if (live(statusA) || statusA === 'REVIEW' || received() >= TOTAL) return
  statusB = 'PENDING'
  amountB = TOTAL - received()
}

/** El QR soltado sigue siendo pagable: Nequi no publica cómo anularlo. */
export function pay (qr: Qr) {
  if (day === 'CLOSED' || statusOf(qr) === 'NONE' || bankOf(qr) !== 'OPEN') return
  if (qr === 'a') bankA = 'PAID'
  else bankB = 'PAID'
}

export function bankCancels (qr: Qr) {
  if (day === 'CLOSED' || statusOf(qr) === 'NONE' || bankOf(qr) !== 'OPEN') return
  if (qr === 'a') bankA = 'CANCELLED'
  else bankB = 'CANCELLED'
}

const answerOf = (qr: Qr): Answer => bankOf(qr) === 'PAID' ? 'PAID' : bankOf(qr) === 'OPEN' ? 'PENDING' : 'CANCELLED'

/** La caja pregunta por el QR que tenga en pantalla. */
export function askDesk (qr: Qr) {
  if (!polled(qr) || deskAnswer !== 'NONE') return
  deskQr = qr
  deskAnswer = answerOf(qr)
}

/**
 * El proceso de fondo atiende por fecha de próxima consulta: con dos QR vigilados, alterna. Uno soltado no deja ciego al vigente.
 * @fair
 */
export function askWorker () {
  if (workerAnswer !== 'NONE') return
  const next: Qr = workerQr === 'a' ? (polled('b') ? 'b' : 'a') : (polled('a') ? 'a' : 'b')
  if (!polled(next)) return
  workerQr = next
  workerAnswer = answerOf(next)
}

export function loseAnswer (slot: Slot) {
  if (lost >= MAX_LOST) return
  if (slot === 'desk') {
    if (deskAnswer === 'NONE' || deskAnswer === 'LOST') return
    deskAnswer = 'LOST'
  } else {
    if (workerAnswer === 'NONE' || workerAnswer === 'LOST') return
    workerAnswer = 'LOST'
  }
  lost += 1
}

/** Cada proceso aplica su propia respuesta. @fair */
export function applyDesk () { applyAnswer('desk') }
/** @fair */
export function applyWorker () { applyAnswer('worker') }

/** Relee el intento dentro de la transacción y decide con el estado de ese momento. */
function applyAnswer (slot: Slot): void {
  const answer = slot === 'desk' ? deskAnswer : workerAnswer
  const qr = slot === 'desk' ? deskQr : workerQr
  if (answer === 'NONE') return
  if (slot === 'desk') deskAnswer = 'NONE'
  else workerAnswer = 'NONE'
  const status = statusOf(qr)
  if (!polled(qr)) return
  if (answer === 'PENDING') {
    if (status === 'REVERSAL_REQUIRED') setStatus(qr, 'PENDING')
    setUnconfirmed(qr, false)
    closeIfClear()
    return
  }
  if (answer === 'CANCELLED') { cancelled(qr); return }
  if (answer === 'LOST') {
    if (status === 'PENDING') { setStatus(qr, 'REVERSAL_REQUIRED'); setUnconfirmed(qr, true) }
    return
  }
  if (status === 'REVERSING' || status === 'REVIEW') {
    if (receiptOf(qr) === 'NONE') setReceipt(qr, 'REVIEW')
    return
  }
  setUnconfirmed(qr, false)
  if (status === 'RELEASED' || checkout !== 'OPEN') {
    setStatus(qr, 'REVIEW')
    setReceipt(qr, 'REVIEW')
    return
  }
  setStatus(qr, 'APPROVED')
  setReceipt(qr, 'HELD')
}

/**
 * Venta, recibos y cobro en un solo commit. Dos llamadas a la vez: la segunda encuentra el cobro cerrado.
 * @fair
 */
export function settle () {
  if (checkout !== 'OPEN' || received() !== TOTAL) return
  if (sale !== 'NONE') {
    checkout = 'REVIEW'
    if (receiptA === 'HELD') receiptA = 'REVIEW'
    if (receiptB === 'HELD') receiptB = 'REVIEW'
    return
  }
  sale = 'WALLET'
  salesRegistered += 1
  checkout = 'COMPLETED'
  if (receiptA === 'HELD') receiptA = 'APPLIED'
  if (receiptB === 'HELD') receiptB = 'APPLIED'
}

/** La caja suelta el QR, con confirmación reciente o con autorización. */
export function release () {
  if (checkout !== 'OPEN' || received() >= TOTAL) return
  if (statusA === 'REVERSING' || statusB === 'REVERSING') return
  if (live(statusA)) statusA = 'RELEASED'
  if (live(statusB)) statusB = 'RELEASED'
  if (receiptA === 'HELD' || receiptB === 'HELD' || statusA === 'REVIEW' || statusB === 'REVIEW') checkout = 'REVIEW'
  else checkout = 'CANCELLED'
  if (receiptA === 'HELD') receiptA = 'REVIEW'
  if (receiptB === 'HELD') receiptB = 'REVIEW'
}

/** Pagado del todo y sin venta: alguien autorizado lo suelta para devolver el dinero. Compite con `settle`. */
export function releasePaid () {
  if (checkout !== 'OPEN' || received() < TOTAL) return
  checkout = 'REVIEW'
  if (receiptA === 'HELD') receiptA = 'REVIEW'
  if (receiptB === 'HELD') receiptB = 'REVIEW'
}

/** Alguien resuelve a mano el dinero retenido por el cobro («abono soltado», «venta ya pagada»). */
export function resolveFunds () {
  if (checkout !== 'REVIEW') return
  if (statusA === 'APPROVED' && receiptA === 'REVIEW') receiptA = 'RESOLVED'
  if (statusB === 'APPROVED' && receiptB === 'REVIEW') receiptB = 'RESOLVED'
  closeIfClear()
}

/** Registro directo: la compuerta exige que el cobro electrónico esté soltado sin dinero. */
export function sellByOtherMeans () {
  if (sale !== 'NONE' || checkout === 'OPEN' || checkout === 'REVIEW') return
  sale = 'CASH'
  salesRegistered += 1
}

/** Desde REVERSING solo si el envío anterior ya terminó: sin marca, o con la duda declarada. */
export function requestReversal (qr: Qr) {
  const status = statusOf(qr)
  const heldBack = status === 'APPROVED' && receiptOf(qr) === 'REVIEW' && checkout !== 'COMPLETED'
  if (!heldBack && status !== 'REVERSAL_REQUIRED' && status !== 'REVIEW' && status !== 'REVERSING') return
  if (status === 'REVERSING' && markOf(qr) !== 0 && !doubtOf(qr)) return
  // Índice único de intento vivo por cobro.
  if (live(statusOf(qr === 'a' ? 'b' : 'a'))) return
  setStatus(qr, 'REVERSING')
  setWatch(qr, false)
  setDoubt(qr, false)
  setMark(qr, 0)
}

/**
 * Consulta antes de enviar (`blind`: Nequi no contesta el estado), marca el envío y llama: el reverso puede ejecutarse aunque
 * la respuesta se pierda. Sin pago visto no se envía nada: el QR se suelta y se vigila.
 */
export function sendReverse (qr: Qr, blind: boolean, answered: boolean) {
  if (statusOf(qr) !== 'REVERSING' || markOf(qr) !== 0) return
  if (!blind) {
    if (bankOf(qr) === 'CANCELLED' || bankOf(qr) === 'REFUNDED') { cancelled(qr); return }
    if (bankOf(qr) === 'OPEN' && receiptOf(qr) === 'NONE') { setStatus(qr, 'RELEASED'); setUnconfirmed(qr, false); closeIfClear(); return }
    if (receiptOf(qr) === 'NONE') setReceipt(qr, 'REVIEW')
  }
  if (sends >= MAX_SENDS) return
  sends += 1
  setMark(qr, sends)
  const done = bankOf(qr) === 'PAID'
  if (done) {
    if (qr === 'a') bankA = 'REFUNDED'
    else bankB = 'REFUNDED'
  }
  const answer = !answered ? 'LOST' : done ? 'DONE' : 'REJECTED'
  if (sends === 1) { flight1 = answer; flight1Qr = qr } else { flight2 = answer; flight2Qr = qr }
}

/**
 * Un reverso confirmado vale aunque el intento se haya movido; el resto solo cambia el estado si es el envío vigente.
 * @fair
 */
export function reverseReply (first: boolean) {
  const answer = first ? flight1 : flight2
  const qr = first ? flight1Qr : flight2Qr
  if (answer === 'NONE') return
  if (first) flight1 = 'NONE'
  else flight2 = 'NONE'
  const status = statusOf(qr)
  if (answer === 'DONE') {
    if (status !== 'REVERSING' && status !== 'REVIEW' && status !== 'RELEASED') return
    setStatus(qr, 'REVERSED')
    setUnconfirmed(qr, false)
    setWatch(qr, false)
    setDoubt(qr, false)
    if (receiptOf(qr) === 'REVIEW') setReceipt(qr, 'REVERSED')
    closeIfClear()
    return
  }
  if (status !== 'REVERSING' || markOf(qr) !== (first ? 1 : 2)) return
  setUnconfirmed(qr, false)
  if (answer === 'LOST') { setDoubt(qr, true); return }
  setStatus(qr, 'REVIEW')
  setWatch(qr, true)
}

/** El proceso murió entre marcar el envío y guardar la respuesta: pasado el plazo de red, se declara la duda. */
export function noticeSilence (qr: Qr) {
  if (statusOf(qr) !== 'REVERSING' || markOf(qr) === 0 || doubtOf(qr)) return
  if ((markOf(qr) === 1 ? flight1 : flight2) !== 'NONE') return
  setDoubt(qr, true)
}

/** El proceso muere: se pierde la memoria; la base y Nequi conservan lo suyo. */
export function crash () {
  if (crashes >= MAX_CRASHES || (deskAnswer === 'NONE' && workerAnswer === 'NONE' && flight1 === 'NONE' && flight2 === 'NONE')) return
  crashes += 1
  deskAnswer = 'NONE'
  workerAnswer = 'NONE'
  flight1 = 'NONE'
  flight2 = 'NONE'
}

/** @fair */
export function closeDay () {
  if (day === 'OPEN') day = 'CLOSED'
}

/** La venta se registra una sola vez, por la vía que sea. */
export const oneSale = () => salesRegistered <= 1
/** Solo cuenta para la venta el dinero que Nequi conserva como pagado. */
export const creditIsRealMoney = () => (!counts(receiptA) || bankA === 'PAID') && (!counts(receiptB) || bankB === 'PAID')
/** Una venta pagada con QR quedó cubierta exactamente. */
export const walletSaleIsCovered = () =>
  sale !== 'WALLET' || (receiptA === 'APPLIED' ? 1 : 0) + (receiptB === 'APPLIED' ? amountB : 0) === TOTAL
/** Nunca se retiene más de lo que vale la venta. */
export const neverOverCredited = () => received() <= TOTAL
/** Un recibo aplicado pertenece a una venta cobrada por esta vía. */
export const appliedBelongsToSale = () => (receiptA !== 'APPLIED' && receiptB !== 'APPLIED') || (sale === 'WALLET' && checkout === 'COMPLETED')
/** «Reversado» solo si Nequi lo devolvió. */
export const reversedIsReal = () => (statusA !== 'REVERSED' || bankA === 'REFUNDED') && (statusB !== 'REVERSED' || bankB === 'REFUNDED')
/** Un cobro en revisión siempre tiene algo por resolver: si no, impediría cobrar la venta y nadie podría cerrarlo. */
export const reviewIsNeverStuck = () => checkout !== 'REVIEW' || receiptA === 'REVIEW' || receiptB === 'REVIEW' ||
  live(statusA) || live(statusB) || statusA === 'REVIEW' || statusB === 'REVIEW' || unconfirmedA || unconfirmedB
/** Un recibo devuelto lo devolvió Nequi. */
export const reversedReceiptIsReal = () => (receiptA !== 'REVERSED' || bankA === 'REFUNDED') && (receiptB !== 'REVERSED' || bankB === 'REFUNDED')
/** Dos reversos del mismo pago nunca viajan a la vez. */
export const neverTwoReversesInFlight = () => flight1 === 'NONE' || flight2 === 'NONE' || flight1Qr !== flight2Qr
/** Con un reverso pedido, ese pago no cuenta para la venta. */
export const reversingNeverCredits = () => (statusA !== 'REVERSING' || !counts(receiptA)) && (statusB !== 'REVERSING' || !counts(receiptB))
/** Un pago vivo en Nequi nunca queda en un estado que lo dé por inexistente. */
export const paidIsNeverDenied = () =>
  !(bankA === 'PAID' && (statusA === 'CANCELLED' || statusA === 'REVERSED')) && !(bankB === 'PAID' && (statusB === 'CANCELLED' || statusB === 'REVERSED'))
/** Una venta cobrada por otra vía no retiene dinero como si faltara cobrarla. */
export const cashSaleHoldsNothing = () => sale !== 'CASH' || (!counts(receiptA) && !counts(receiptB))

/** Pagado en Nequi y sin recibo aquí, en el estado que sea: también con un reverso en curso o rechazado. */
const unseen = (qr: Qr): boolean => bankOf(qr) === 'PAID' && receiptOf(qr) === 'NONE'
/**
 * Todo pago termina visto y, con el dinero completo, el cobro termina: aunque la pantalla se cierre o el proceso muera.
 * @eventually
 */
export const everyPaymentIsSeen = () => day === 'CLOSED' && !unseen('a') && !unseen('b') && (checkout !== 'OPEN' || received() < TOTAL)
