/**
 * Cuentas por pagar de UNA factura de proveedor: pagos, anticipos, notas crédito y anulaciones contra el diario.
 *
 * Código real ejecutado: `supplierInvoiceEntry`, `supplierPaymentEntry`, `advanceApplicationEntry`,
 * `supplierCreditNoteEntry` (accounting/domain/purchase-posting-rules.ts) y `normalizeDraft`
 * (accounting/domain/journal.ts): cada asiento del modelo pasa por la validación real de partida doble.
 * Transcrito: `SequelizeSupplierPaymentRepository.pay/applyAdvance/void` y `applyToInvoices`,
 * el tope por saldo de `SequelizeSupplierCreditNoteRepository.create`, `SequelizeSupplierInvoiceRepository.void`
 * y `reverseEntry` (asiento espejo). El pago en efectivo incluye el movimiento de caja (Dr 1330 / Cr 1105).
 * Cada acción es una transacción que bloquea factura y pago.
 *
 * Cotas: factura de 3 centavos sin impuesto, dos pagos de 1|2|3, una aplicación de anticipo por pago, notas de 1|2.
 * Fuera del modelo: varias facturas o proveedores, impuestos (ver purchases/credit-note-tax), claves de idempotencia
 * (ver concurrency/idempotency), sesión de caja.
 */
import { type EntryDraft, normalizeDraft } from '../../../src/modules/accounting/domain/journal'
import {
  advanceApplicationEntry, supplierCreditNoteEntry, supplierInvoiceEntry, supplierPaymentEntry
} from '../../../src/modules/accounting/domain/purchase-posting-rules'

type PaymentStatus = 'NONE' | 'POSTED' | 'VOIDED'
type Method = 'BANK' | 'CASH'
type Slot = 'p1' | 'p2'
const TOTAL = 3n
const facts = { accountingDate: '2026-12-22', createdBy: 'u', thirdPartyId: 's', supplierName: 's' }

let invoicePosted = true
let paid = 0n
let credited = 0n
let creditNotes = 0

let status1: PaymentStatus = 'NONE'
let method1: Method = 'BANK'
let amount1 = 0n
let applied1 = 0n
/** Aplicado al registrar el pago (asiento SUPPLIER_PAYMENT) y por anticipo (asiento ADVANCE_APPLICATION). */
let atCreation1 = 0n
let advance1 = 0n
let status2: PaymentStatus = 'NONE'
let method2: Method = 'BANK'
let amount2 = 0n
let applied2 = 0n
let atCreation2 = 0n
let advance2 = 0n

/** Saldos del diario por concepto. */
let payable = 0n // 2205 (crédito)
let advances = 0n // 1330 (débito)
let moneyOut = 0n // 111005 + 1105 (crédito)
let goodsNotInvoiced = 3n // 220510 (crédito): la recepción ya está contabilizada
let inventory = 3n // 1435 (débito)
let costOfSales = 0n
/** Algún asiento fue rechazado por `normalizeDraft` (descuadrado, negativo o de una sola línea). */
let rejectedEntry = false

const post = (draft: EntryDraft, sign: 1n | -1n): void => {
  let normalized: EntryDraft
  try { normalized = normalizeDraft(draft) } catch { rejectedEntry = true; return }
  for (const line of normalized.lines) {
    const amount = (line.debitMinor - line.creditMinor) * sign
    if (line.concept === 'ACCOUNTS_PAYABLE') payable -= amount
    else if (line.concept === 'SUPPLIER_ADVANCES') advances += amount
    else if (line.concept === 'BANK_ACCOUNT') moneyOut -= amount
    else if (line.concept === 'GOODS_RECEIVED_NOT_INVOICED') goodsNotInvoiced -= amount
    else if (line.concept === 'INVENTORY') inventory += amount
    else if (line.concept === 'COST_OF_SALES') costOfSales += amount
  }
}
const invoiceDraft = (): EntryDraft => supplierInvoiceEntry({
  ...facts, invoiceId: 'i', docLabel: 'F1', provisionalMinor: TOTAL, deltaInStockMinor: 0n, deltaSoldMinor: 0n, deductibleMinor: 0n, totalMinor: TOTAL
})
const paymentDraft = (slot: Slot, method: Method, amountMinor: bigint, appliedMinor: bigint): EntryDraft =>
  supplierPaymentEntry({ ...facts, paymentId: slot, number: 1, method, amountMinor, appliedMinor })
const balance = (): bigint => TOTAL - paid - credited

// La factura ya está registrada: Dr 220510 / Cr 2205.
post(invoiceDraft(), 1n)

/** Pago con aplicación opcional a la factura; el resto queda como anticipo. */
export function pay (slot: Slot, method: Method, amount: 1 | 2 | 3, apply: 0 | 1 | 2 | 3) {
  if ((slot === 'p1' ? status1 : status2) !== 'NONE') return
  const amountMinor = BigInt(amount)
  const appliedMinor = BigInt(apply)
  if (appliedMinor > amountMinor) return // PURCHASE_PAYMENT_OVERAPPLIED
  if (appliedMinor > 0n) {
    if (!invoicePosted) return // PURCHASE_INVOICE_ALREADY_VOIDED
    if (appliedMinor > balance()) return // PURCHASE_PAYMENT_EXCEEDS_BALANCE
    paid += appliedMinor
  }
  if (method === 'CASH') { advances += amountMinor; moneyOut += amountMinor } // movimiento de caja SUPPLIER_PAYMENT
  if (slot === 'p1') { status1 = 'POSTED'; method1 = method; amount1 = amountMinor; applied1 = appliedMinor; atCreation1 = appliedMinor } else { status2 = 'POSTED'; method2 = method; amount2 = amountMinor; applied2 = appliedMinor; atCreation2 = appliedMinor }
  post(paymentDraft(slot, method, amountMinor, appliedMinor), 1n)
}

/** Aplica el saldo no aplicado de un pago a la factura. */
export function applyAdvance (slot: Slot, apply: 1 | 2) {
  const posted = (slot === 'p1' ? status1 : status2) === 'POSTED'
  if (!posted || (slot === 'p1' ? advance1 : advance2) > 0n) return // cota: una aplicación por pago
  const total = BigInt(apply)
  const free = slot === 'p1' ? amount1 - applied1 : amount2 - applied2
  if (total > free) return // PURCHASE_PAYMENT_OVERAPPLIED
  if (!invoicePosted || total > balance()) return
  paid += total
  if (slot === 'p1') { applied1 += total; advance1 = total } else { applied2 += total; advance2 = total }
  post(advanceApplicationEntry({ ...facts, applicationId: `adv-${slot}`, amountMinor: total }), 1n)
}

/** Anula un pago: devuelve el saldo a la factura y reversa sus asientos (y el efectivo a caja). */
export function voidPayment (slot: Slot) {
  if ((slot === 'p1' ? status1 : status2) !== 'POSTED') return
  const method = slot === 'p1' ? method1 : method2
  const amountMinor = slot === 'p1' ? amount1 : amount2
  const atCreation = slot === 'p1' ? atCreation1 : atCreation2
  const advance = slot === 'p1' ? advance1 : advance2
  if (method === 'CASH') { advances -= amountMinor; moneyOut -= amountMinor } // movimiento REVERSAL IN
  paid -= atCreation + advance
  if (advance > 0n) post(advanceApplicationEntry({ ...facts, applicationId: `adv-${slot}`, amountMinor: advance }), -1n)
  post(paymentDraft(slot, method, amountMinor, atCreation), -1n)
  if (slot === 'p1') { status1 = 'VOIDED'; applied1 = 0n; atCreation1 = 0n; advance1 = 0n } else { status2 = 'VOIDED'; applied2 = 0n; atCreation2 = 0n; advance2 = 0n }
}

/** Nota crédito de rebaja (sin devolución física) con todas las unidades aún en existencia. */
export function creditNote (value: 1 | 2) {
  const total = BigInt(value)
  if (!invoicePosted || creditNotes >= 2) return // cota: dos notas
  if (total > TOTAL - credited) return // PURCHASE_CREDIT_EXCEEDS_LINE
  if (total > balance()) return // PURCHASE_CREDIT_EXCEEDS_BALANCE
  credited += total
  creditNotes += 1
  post(supplierCreditNoteEntry({ ...facts, creditNoteId: `nc-${creditNotes}`, docLabel: 'NC', totalMinor: total, inStockMinor: total, soldMinor: 0n, deductibleMinor: 0n }), 1n)
}

/** Anulación de la factura: solo sin pagos ni notas crédito. */
export function voidInvoice () {
  if (!invoicePosted) return
  if (paid !== 0n || credited !== 0n) return // PURCHASE_INVOICE_HAS_PAYMENTS
  invoicePosted = false
  post(invoiceDraft(), -1n)
}

const activeApplied = (): bigint => atCreation1 + advance1 + atCreation2 + advance2
const openAdvances = (): bigint => (status1 === 'POSTED' ? amount1 - applied1 : 0n) + (status2 === 'POSTED' ? amount2 - applied2 : 0n)
const postedPayments = (): bigint => (status1 === 'POSTED' ? amount1 : 0n) + (status2 === 'POSTED' ? amount2 : 0n)

/** Nunca se abona ni se acredita más que el valor de la factura. */
export const invoiceNeverOverpaid = () => paid >= 0n && credited >= 0n && paid + credited <= TOTAL
/** Lo abonado a la factura es exactamente la suma de las aplicaciones activas. */
export const paidEqualsActiveApplications = () => paid === activeApplied()
/** Un pago nunca aplica más de su valor y su aplicado es la suma de sus aplicaciones. */
export const paymentNeverOverapplied = () => applied1 <= amount1 && applied2 <= amount2 &&
  applied1 === atCreation1 + advance1 && applied2 === atCreation2 + advance2
/** Ningún asiento de compras sale descuadrado, negativo o incompleto. */
export const everyEntryBalances = () => !rejectedEntry
/** 2205 = saldo de la factura abierta. */
export const payableMatchesInvoiceBalance = () => payable === (invoicePosted ? balance() : 0n)
/** 1330 = anticipos sin aplicar de los pagos vigentes. */
export const advancesMatchUnappliedPayments = () => advances === openAdvances()
/** El dinero que salió (banco y caja) es el de los pagos vigentes. */
export const moneyOutMatchesPostedPayments = () => moneyOut === postedPayments()
/** La cuenta puente de recepciones queda saldada mientras la factura esté registrada. */
export const bridgeAccountIsCleared = () => goodsNotInvoiced === (invoicePosted ? 0n : 3n)
/** 1435 solo baja por las rebajas acreditadas. */
export const inventoryMatchesCredits = () => inventory === 3n - credited && costOfSales === 0n
