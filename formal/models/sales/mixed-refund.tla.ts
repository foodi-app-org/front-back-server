/**
 * Devoluciones sucesivas de una venta mixta: cada parte vuelve por su medio y nunca más de lo que entró por él.
 *
 * Código real ejecutado: `planLegs` (sales_refunds/domain/refund-legs.ts) y, dentro, `roundedCashRefund`.
 * Transcrito: solicitar (una pendiente por venta bloquea otra), confirmar (todos los tramos y su asiento en una transacción) y retirar
 * (`manage-sale-refunds.usecase`). Dos personas confirman a la vez y el proceso puede repetir una confirmación.
 *
 * Cotas: neto 851 centavos (número impar para que haya restos), unidad de efectivo 50, efectivo 300 | 301 redondeado a 300, un medio electrónico
 * con el resto, devoluciones de 100, 333 o todo lo restante, un retiro. Fuera del modelo: líneas, impuestos (refunds.tla.ts), propina y caja sin saldo.
 */
import { planLegs } from '../../../src/modules/sales_refunds/domain/refund-legs'

const NET = 851n
const UNIT = 50n
const MAX_WITHDRAWN = 1

/** La parte en efectivo exacta, o cobrada con un redondeo a favor del cliente. */
let cashApplied: 300n | 301n
let status: 'NONE' | 'PENDING_EXTERNAL' = 'NONE'
let pendingCash = 0n
let pendingCashOut = 0n
let pendingWallet = 0n
let cashReturned = 0n
let cashOut = 0n
let walletReturned = 0n
/** Asiento de las devoluciones: mercancía al débito, medios al crédito. */
let debit = 0n
let credit = 0n
let withdrawn = 0
let negative = false

const cashSettled = (): bigint => 300n
const walletApplied = (): bigint => NET - cashApplied
const post = (cash: bigint, out: bigint, wallet: bigint): void => {
  cashReturned += cash
  cashOut += out
  walletReturned += wallet
  debit += cash + wallet
  credit += cash + wallet
}

export function request (size: 100n | 333n | 851n) {
  if (status !== 'NONE') return
  const left = NET - cashReturned - walletReturned
  const amount = size < left ? size : left
  if (amount === 0n) return
  const payments = [
    { id: 'c', payId: 'c', paymentKind: 'CASH', amountAppliedMinor: cashApplied, settlementAmountMinor: cashSettled() },
    { id: 'w', payId: 'w', paymentKind: 'DIGITAL_WALLET', amountAppliedMinor: walletApplied(), settlementAmountMinor: walletApplied() }
  ]
  const before = [{ status: 'COMPLETED', originalPaymentId: 'c', amountMinor: '0', legs: [
    { originalPaymentId: 'c', amountMinor: String(cashReturned) }, { originalPaymentId: 'w', amountMinor: String(walletReturned) }
  ] }]
  const legs = planLegs({ netMinor: NET, payment: payments[0], payments } as never, before as never, amount, UNIT)
  let cash = 0n
  let out = 0n
  let wallet = 0n
  for (const leg of legs) {
    if (leg.amountMinor <= 0n || leg.settlementMinor < 0n) negative = true
    if (leg.payment.id === 'c') { cash = leg.amountMinor; out = leg.settlementMinor } else wallet = leg.amountMinor
  }
  if (wallet === 0n) { post(cash, out, 0n); return }
  status = 'PENDING_EXTERNAL'
  pendingCash = cash
  pendingCashOut = out
  pendingWallet = wallet
}

/** Repetirla, o que confirmen dos a la vez, encuentra la devolución ya cerrada. */
export function confirm () {
  if (status !== 'PENDING_EXTERNAL') return
  post(pendingCash, pendingCashOut, pendingWallet)
  status = 'NONE'
  pendingCash = 0n
  pendingCashOut = 0n
  pendingWallet = 0n
}

export function withdraw () {
  if (status !== 'PENDING_EXTERNAL' || withdrawn >= MAX_WITHDRAWN) return
  withdrawn += 1
  status = 'NONE'
  pendingCash = 0n
  pendingCashOut = 0n
  pendingWallet = 0n
}

const full = (): boolean => cashReturned + walletReturned === NET
export const neverAboveEachPayment = () => cashReturned + pendingCash <= cashApplied && walletReturned + pendingWallet <= walletApplied()
export const neverAboveSale = () => cashReturned + walletReturned + pendingCash + pendingWallet <= NET
export const cashIsDeliverable = () => cashOut % UNIT === 0n && cashOut <= cashSettled()
/** Devuelta por completo: cada medio queda en cero, y la caja entregó exactamente lo que recibió. */
export const fullRefundClosesEveryPayment = () => !full() || (cashReturned === cashApplied && walletReturned === walletApplied() && cashOut === cashSettled())
export const entriesAreBalanced = () => debit === credit && debit === cashReturned + walletReturned
export const noNegativeLeg = () => !negative
export const pendingMovesNothing = () => status !== 'NONE' || (pendingCash === 0n && pendingWallet === 0n && pendingCashOut === 0n)
