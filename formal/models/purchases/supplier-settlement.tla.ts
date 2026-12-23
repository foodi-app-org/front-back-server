/**
 * Liquidación de una deuda con proveedor cuando la caja solo mueve múltiplos de su unidad.
 *
 * Código real ejecutado: `quoteSettlement`, `assertSurplusResolved`, `assertMixedLegs`, `shareAcrossLegs`
 * (purchases/domain/supplier-settlement.ts) y `supplierPaymentEntry` (accounting/domain/purchase-posting-rules.ts).
 * Transcrito: `SequelizeSupplierPaymentRepository.pay/void` (una transacción por acción) y `postMovement`
 * (representable, saldo de caja). La consulta previa y la confirmación son pasos separados: entre ambos otra persona
 * puede pagar, así que el servidor decide con el saldo vigente.
 *
 * Cotas: una factura de 5 centavos, unidad de caja 2, caja con 6, dos operaciones de valor 3|5, reintento de cada una.
 * Fuera del modelo: varias facturas o proveedores, cierre de caja, notas crédito y aplicación posterior de anticipos
 * (ver purchases/payables).
 */
import { supplierPaymentEntry } from '../../../src/modules/accounting/domain/purchase-posting-rules'
import { assertMixedLegs, assertSurplusResolved, quoteSettlement, shareAcrossLegs, type SettlementOptionKind } from '../../../src/modules/purchases/domain/supplier-settlement'

type Slot = 'a' | 'b'
type Status = 'NONE' | 'QUOTED' | 'POSTED' | 'VOIDED' | 'REFUSED'
const DEBT = 5n
const UNIT = 2n
const DRAWER = 6n

let paid = 0n
let drawer = 6n
/** Diario: 1105, 111005, 2205 y 1330 en débito − crédito. */
let ledgerCash = 0n
let ledgerBank = 0n
let ledgerPayable = -5n
let ledgerAdvances = 0n

let statusA: Status = 'NONE'
let amountA = 0n
let seenA = 0n
let cashA = 0n
let bankA = 0n
let appliedA = 0n
let ackA = 0n
let postsA = 0n
let statusB: Status = 'NONE'
let amountB = 0n
let seenB = 0n
let cashB = 0n
let bankB = 0n
let appliedB = 0n
let ackB = 0n
let postsB = 0n

const post = (method: 'CASH' | 'BANK', amountMinor: bigint, appliedMinor: bigint, sign: 1n | -1n): void => {
  if (method === 'CASH') { ledgerAdvances += amountMinor * sign; ledgerCash -= amountMinor * sign } // movimiento de caja
  const draft = supplierPaymentEntry({ paymentId: 'p', number: 1, accountingDate: '2026-12-22', createdBy: 'u', thirdPartyId: 's', supplierName: 's', method, amountMinor, appliedMinor })
  for (const line of draft.lines) {
    const net = (line.debitMinor - line.creditMinor) * sign
    if (line.concept === 'ACCOUNTS_PAYABLE') ledgerPayable += net
    else if (line.concept === 'SUPPLIER_ADVANCES') ledgerAdvances += net
    else if (line.concept === 'BANK_ACCOUNT') ledgerBank += net
  }
}

/** La pantalla consulta deuda y opciones; no escribe nada. */
export function quote (slot: Slot, amount: 3 | 5) {
  if ((slot === 'a' ? statusA : statusB) !== 'NONE') return
  if (slot === 'a') { statusA = 'QUOTED'; amountA = BigInt(amount); seenA = DEBT - paid } else { statusB = 'QUOTED'; amountB = BigInt(amount); seenB = DEBT - paid }
}

/** Confirma una opción calculada con la deuda que se vio. `acknowledge`: marcó que el excedente es anticipo. */
export function confirm (slot: Slot, kind: SettlementOptionKind, acknowledge: boolean) {
  const status = slot === 'a' ? statusA : statusB
  if (status !== 'QUOTED') return // un reintento con la misma clave devuelve el pago existente
  const amount = slot === 'a' ? amountA : amountB
  const seen = slot === 'a' ? seenA : seenB
  const option = quoteSettlement({ debtMinor: seen, amountMinor: amount, unitMinor: UNIT, cashAvailableMinor: DRAWER, supplierActive: true }).options.find(item => item.kind === kind)
  if (!option || !option.available) return
  const items = option.appliedMinor > 0n ? [{ invoiceId: 'i', amountMinor: option.appliedMinor }] : []
  const mixed = kind === 'MIXED'
  let accepted = true
  try {
    assertSurplusResolved(option.deliveredMinor, option.appliedMinor, acknowledge && option.advanceMinor > 0n ? { amountMinor: option.advanceMinor, reason: 'r' } : null)
    if (mixed) assertMixedLegs(option.deliveredMinor, option.cashMinor, items)
  } catch { accepted = false }
  if (option.cashMinor % UNIT !== 0n || option.cashMinor > drawer) accepted = false // CASH_NOT_REPRESENTABLE, INSUFFICIENT_DRAWER
  if (option.appliedMinor > DEBT - paid) accepted = false // PURCHASE_PAYMENT_EXCEEDS_BALANCE
  if (!accepted) { if (slot === 'a') statusA = 'REFUSED'; else statusB = 'REFUSED'; return }
  const shares = mixed ? shareAcrossLegs(items, option.cashMinor) : { cash: items, bank: items }
  if (option.cashMinor > 0n) { drawer -= option.cashMinor; post('CASH', option.cashMinor, shares.cash[0]?.amountMinor ?? 0n, 1n) }
  if (option.bankMinor > 0n) post('BANK', option.bankMinor, shares.bank[0]?.amountMinor ?? 0n, 1n)
  paid += option.appliedMinor
  if (slot === 'a') { statusA = 'POSTED'; cashA = option.cashMinor; bankA = option.bankMinor; appliedA = option.appliedMinor; ackA = acknowledge ? option.advanceMinor : 0n; postsA += 1n } else { statusB = 'POSTED'; cashB = option.cashMinor; bankB = option.bankMinor; appliedB = option.appliedMinor; ackB = acknowledge ? option.advanceMinor : 0n; postsB += 1n }
}

/** Anula la operación completa: las dos partes de un mixto en la misma transacción. */
export function voidSettlement (slot: Slot) {
  if ((slot === 'a' ? statusA : statusB) !== 'POSTED') return
  const cash = slot === 'a' ? cashA : cashB
  const bank = slot === 'a' ? bankA : bankB
  const applied = slot === 'a' ? appliedA : appliedB
  const items = [{ invoiceId: 'i', amountMinor: applied }]
  const shares = cash > 0n && bank > 0n ? shareAcrossLegs(items, cash) : { cash: items, bank: items }
  if (cash > 0n) { drawer += cash; post('CASH', cash, shares.cash[0]?.amountMinor ?? 0n, -1n) }
  if (bank > 0n) post('BANK', bank, shares.bank[0]?.amountMinor ?? 0n, -1n)
  paid -= applied
  if (slot === 'a') { statusA = 'VOIDED'; cashA = 0n; bankA = 0n; appliedA = 0n; ackA = 0n } else { statusB = 'VOIDED'; cashB = 0n; bankB = 0n; appliedB = 0n; ackB = 0n }
}

/** 1330 es exactamente lo que alguien reconoció como anticipo: ninguno aparece solo. */
export const advancesAreAcknowledged = () => ledgerAdvances === ackA + ackB && ackA === cashA + bankA - appliedA && ackB === cashB + bankB - appliedB
/** La caja física y la contable bajan lo mismo, y siempre en valores que existen. */
export const drawerMatchesLedger = () => drawer - DRAWER === ledgerCash && drawer >= 0n && drawer % UNIT === 0n
/** 2205 = saldo de la factura. */
export const payableMatchesDebt = () => -ledgerPayable === DEBT - paid
/** Nunca se paga más que la deuda. */
export const neverOverpaid = () => paid >= 0n && paid <= DEBT
/** Todo lo que salió está en facturas o en anticipos. */
export const everyPesoTraced = () => -(ledgerCash + ledgerBank) === paid + ledgerAdvances
/** Una operación se contabiliza una sola vez. */
export const postedOnce = () => postsA <= 1n && postsB <= 1n
