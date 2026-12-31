/**
 * Corrección de ventas cobradas: solicitud, autorización y aplicación intercaladas con devoluciones y con el cierre del turno.
 *
 * Código real ejecutado: `countExplains`, `drawerCovers` (sales_corrections/domain/sale-correction.ts).
 * Transcrito: `ManageSaleCorrectionsUseCase.request/approve/reject/apply/planPayment/planContent` y las líneas de
 * `paymentCorrectionEntry` (accounting/domain/posting-rules.ts), que no se ejecuta aquí porque fecha con `Intl`. Cada acción es UNA
 * transacción del código real: `apply` vuelve a planear con la venta y las cajas bloqueadas y compara la huella.
 *
 * Cotas: dos ventas de 2 unidades a $ 10 en un mismo turno, una en efectivo y otra por banco; una solicitud abierta por
 * venta; tres correcciones aplicadas en total; cierre con faltante, exacto o sobrante de $ 20; caja de hoy con $ 10 de base.
 * Fuera del modelo: redondeo, impuestos, recetas, costo, propina y domicilio, medios sin efectivo entre sí, vencimientos por
 * reloj, varias cajas de la misma persona y la concurrencia dentro de una transacción (la cubren las pruebas de integración).
 */
import { countExplains, drawerCovers } from '../../../src/modules/sales_corrections/domain/sale-correction'

type Method = 'CASH' | 'BANK_TRANSFER'
type Status = 'NONE' | 'REQUESTED' | 'APPROVED'
interface Sale { method: Method, qty: number, refunded: boolean, version: number, closedEra: boolean }
interface Correction { status: Status, kind: 'PAYMENT' | 'CONTENT', target: number, seen: string, approved: string }

const PRICE = 10n
const SOLD = 2
const none = (): Correction => ({ status: 'NONE', kind: 'PAYMENT', target: 0, seen: '', approved: '' })

let sales: Sale[] = [
  { method: 'CASH', qty: SOLD, refunded: false, version: 1, closedEra: true }, { method: 'BANK_TRANSFER', qty: SOLD, refunded: false, version: 1, closedEra: true }
]
let requests: Correction[] = [none(), none()]
let original: 'OPEN' | 'CLOSED' = 'OPEN'
/** Efectivo esperado: turno de las ventas y caja de hoy. */
let drawer = 20n
let today = 10n
let variance = 0n
let explained = 0n
/** Libro, débito − crédito, partiendo de las dos ventas ya registradas. */
let ledger = { cash: 30n, bank: 20n, vault: 0n, overShort: 0n }
let stock = 0
let applied = 0
/** Marca de una corrección aplicada sin que el propietario autorizara exactamente eso. */
let unauthorized = false

const total = (sale: Sale): bigint => PRICE * BigInt(sale.qty)
/** Turno donde se cobró esta venta: la versión nueva se cobra en la caja de hoy cuando el original ya cerró. */
const inClosed = (sale: Sale): boolean => original === 'CLOSED' && sale.closedEra
const usesToday = (sale: Sale): boolean => original === 'CLOSED' || !sale.closedEra
/** Lo que entra en la huella: la versión de la venta, su cobro, el destino y con qué se liquida. */
const fingerprint = (sale: Sale, kind: Correction['kind'], target: number): string =>
  [kind, target, sale.version, sale.method, sale.qty, inClosed(sale) ? 'CLOSED' : 'OPEN'].join(':')

const paymentDelta = (sale: Sale): bigint => sale.method === 'CASH' ? -total(sale) : total(sale)
const allowed = (sale: Sale, kind: Correction['kind'], target: number): boolean => {
  if (sale.refunded) return false // CORRECTION_HAS_REFUNDS
  if (kind === 'PAYMENT') {
    const delta = paymentDelta(sale)

    return inClosed(sale) ? countExplains({ varianceMinor: variance, explainedMinor: explained }, delta) : drawerCovers(usesToday(sale) ? today : drawer, delta, 0n).ok
  }
  if (target === sale.qty || target < 1 || (target > sale.qty && stock < target - sale.qty)) return false
  const delta = PRICE * BigInt(target - sale.qty)

  return sale.method !== 'CASH' || drawerCovers(usesToday(sale) ? today : drawer, delta, 0n).ok
}

const move = (sale: Sale, delta: bigint): void => {
  if (usesToday(sale)) today += delta
  else drawer += delta
}

export function request (index: 0 | 1, kind: 'PAYMENT' | 'CONTENT', target: 1 | 2 | 3) {
  const sale = sales[index]

  if (requests[index].status !== 'NONE' || applied >= 3 || (kind === 'PAYMENT' && target !== 1) || !allowed(sale, kind, target)) return
  requests[index] = { status: 'REQUESTED', kind, target, seen: fingerprint(sale, kind, target), approved: '' }
}

export function approve (index: 0 | 1) {
  const found = requests[index]

  if (found.status !== 'REQUESTED') return
  requests[index] = { ...found, status: 'APPROVED', approved: found.seen }
}

export function discard (index: 0 | 1) {
  if (requests[index].status === 'NONE') return
  requests[index] = none()
}

export function apply (index: 0 | 1) {
  const found = requests[index]
  const sale = sales[index]

  if (found.status !== 'APPROVED' || !allowed(sale, found.kind, found.target)) return
  if (fingerprint(sale, found.kind, found.target) !== found.seen) return // CORRECTION_CHANGED
  if (found.approved !== fingerprint(sale, found.kind, found.target)) unauthorized = true
  if (found.kind === 'PAYMENT') {
    const next: Method = sale.method === 'CASH' ? 'BANK_TRANSFER' : 'CASH'
    const closed = inClosed(sale)
    const cash = paymentDelta(sale)

    // `concept(CASH)` es caja con el turno abierto y la cuenta de diferencias con el turno ya contado.
    ledger = closed ? { ...ledger, bank: ledger.bank - cash, overShort: ledger.overShort + cash } : { ...ledger, bank: ledger.bank - cash, cash: ledger.cash + cash }
    if (closed) explained += paymentDelta(sale)
    else move(sale, paymentDelta(sale))
    sales[index] = { ...sale, method: next }
  } else {
    const delta = PRICE * BigInt(found.target - sale.qty)

    if (sale.method === 'CASH') { move(sale, delta); ledger = { ...ledger, cash: ledger.cash + delta } } else ledger = { ...ledger, bank: ledger.bank + delta }
    stock -= found.target - sale.qty
    sales[index] = { ...sale, qty: found.target, version: sale.version + 1, closedEra: original === 'OPEN' && sale.closedEra }
  }
  applied++
  requests[index] = none()
}

/** Devolución o cancelación total por su propio módulo; no mira las solicitudes de corrección abiertas. */
export function refund (index: 0 | 1) {
  const sale = sales[index]

  if (sale.refunded || (sale.method === 'CASH' && !drawerCovers(usesToday(sale) ? today : drawer, -total(sale), 0n).ok)) return
  if (sale.method === 'CASH') { move(sale, -total(sale)); ledger = { ...ledger, cash: ledger.cash - total(sale) } } else ledger = { ...ledger, bank: ledger.bank - total(sale) }
  stock += sale.qty
  sales[index] = { ...sale, refunded: true }
}

/** Cierra el turno: lo contado pasa a caja fuerte y la diferencia, a su cuenta. */
export function close (difference: -20 | 0 | 20) {
  const counted = drawer + BigInt(difference)

  if (original !== 'OPEN' || counted < 0n) return
  ledger = { ...ledger, cash: ledger.cash - drawer, vault: counted, overShort: ledger.overShort - BigInt(difference) }
  variance = BigInt(difference); drawer = 0n; original = 'CLOSED'
}

const live = (): Sale[] => sales.filter(sale => !sale.refunded)

/** Ninguna caja queda en negativo. */
export const drawersNeverNegative = () => drawer >= 0n && today >= 0n
/** Efectivo en libros = efectivo esperado en las cajas abiertas. */
export const ledgerCashMatchesDrawers = () => ledger.cash === drawer + today
/** Todo el dinero del libro menos la base es lo vendido y no devuelto: nada se cobra ni se devuelve dos veces. */
export const moneyEqualsLiveSales = () => ledger.cash + ledger.bank + ledger.vault + ledger.overShort - 10n === live().reduce((sum, sale) => sum + total(sale), 0n)
/** Bancos solo tiene lo cobrado por ese medio en ventas vigentes. */
export const bankMatchesMethod = () => ledger.bank === live().filter(sale => sale.method === 'BANK_TRANSFER').reduce((sum, sale) => sum + total(sale), 0n)
/** Las unidades se conservan. */
export const unitsConserved = () => stock + live().reduce((sum, sale) => sum + sale.qty, 0) === SOLD * 2
/** Lo explicado nunca supera ni invierte la diferencia del conteo, y la cuenta de diferencias queda con lo que falta explicar. */
export const varianceStaysBounded = () => (variance < 0n ? explained <= 0n && explained >= variance : explained >= 0n && explained <= variance) && ledger.overShort === explained - variance
/** Nada se aplica sin que el propietario autorizara exactamente esa corrección sobre esa versión. */
export const onlyWhatWasApproved = () => !unauthorized
