/**
 * Devoluciones parciales sucesivas de una venta: importes, impuesto, complementos y efectivo redondeado.
 *
 * Código real ejecutado: `allocateMerchandise`, `refundDelta`, `refundTaxDelta`, `extraDelta`, `roundedCashRefund`
 * (sales_refunds/domain/refund-math.ts).
 * Cada devolución es una transacción con la venta bloqueada (`lockSale`): el modelo las ejecuta atómicas y explora
 * todos los órdenes y tamaños. Lo que cada devolución lee como «ya devuelto» es el acumulado confirmado.
 *
 * Cotas: dos líneas (A: 3 unidades, bruto 101; B: 2 unidades, bruto 50), descuento global 0|1|51|151 centavos,
 * IVA 19 % incluido en A e impuesto fijo por unidad en B, 5 complementos en A, unidad de efectivo 50,
 * cobro redondeado hacia abajo (a favor del cliente) o hacia arriba (a favor del comercio).
 * Fuera del modelo: devoluciones externas pendientes (PENDING_EXTERNAL), propina/domicilio, varias formas de pago.
 */
import { allocateMerchandise, extraDelta, refundDelta, refundTaxDelta, roundedCashRefund } from '../../../src/modules/sales_refunds/domain/refund-math'

const SOLD_A = 3
const SOLD_B = 2
const GROSS_A = 101n
const GROSS_B = 50n
const EXTRAS_A = 5
const CASH_UNIT = 50n

/** Descuento global de la venta; el modelo explora los cuatro. */
let discount: 0 | 1 | 51 | 151
/** Sentido del redondeo con que se cobró la venta; el modelo explora ambos. */
let direction: 'DOWN' | 'UP'
let refundedA = 0
let refundedB = 0
let paid = 0n
let taxPaid = 0n
let extrasRestored = 0
let cashPaid = 0n
/** Algún paso calculó un importe, impuesto, complemento o efectivo negativo. */
let negativeStep = false
/** Algún paso devolvió más impuesto que importe. */
let taxAboveAmount = false

const net = (): bigint => GROSS_A + GROSS_B - BigInt(discount)
const lineNets = (): { a: bigint, b: bigint } => {
  // Limitación de tla-ts 0.0.24: no modela `localeCompare` sobre cadenas dinámicas, y `allocateMerchandise` lo usa
  // para desempatar residuos iguales. Con dos líneas solo empatan el reparto sin descuento (neto = bruto) y el de
  // neto cero, cuyos resultados no dependen del desempate; el resto pasa por el código real.
  if (discount === 0) return { a: GROSS_A, b: GROSS_B }
  if (net() === 0n) return { a: 0n, b: 0n }
  const lines = allocateMerchandise([
    { lineId: 'a', soldQuantity: SOLD_A, grossMinor: GROSS_A }, { lineId: 'b', soldQuantity: SOLD_B, grossMinor: GROSS_B }
  ], net())
  return { a: lines[0].netMinor, b: lines[1].netMinor }
}
/** IVA 19 % incluido en el neto de A. */
const taxA = (): bigint => lineNets().a * 19n / 119n
/** Impuesto fijo de 1 centavo por unidad en B, acotado al neto de la línea (el snapshot nunca supera el neto). */
const taxB = (): bigint => { const b = lineNets().b; return b < 2n ? b : 2n }
/** Efectivo cobrado por la mercancía, en denominaciones del turno. */
const physical = (): bigint => {
  const rest = net() % CASH_UNIT
  return direction === 'UP' && rest !== 0n ? net() - rest + CASH_UNIT : net() - rest
}

export function refund (line: 'a' | 'b', qty: 1 | 2 | 3) {
  const nets = lineNets()
  const sold = line === 'a' ? SOLD_A : SOLD_B
  const before = line === 'a' ? refundedA : refundedB
  if (before + qty > sold) return // REFUND_QUANTITY_EXCEEDED (planRefund lo rechaza con las cantidades confirmadas)
  const lineNet = line === 'a' ? nets.a : nets.b
  const amount = refundDelta(lineNet, sold, before, qty)
  const tax = line === 'a' ? refundTaxDelta(lineNet, taxA(), sold, before, qty) : refundTaxDelta(lineNet, taxB(), sold, before, qty, true)
  const extras = line === 'a' ? extraDelta(EXTRAS_A, sold, before, qty) : 0
  const cash = roundedCashRefund({ netMinor: net(), physicalNetMinor: physical(), unitMinor: CASH_UNIT, refundedBeforeMinor: paid, amountMinor: amount })
  if (amount < 0n || tax < 0n || extras < 0 || cash < 0n) negativeStep = true
  if (tax > amount) taxAboveAmount = true
  if (line === 'a') refundedA += qty; else refundedB += qty
  paid += amount
  taxPaid += tax
  extrasRestored += extras
  cashPaid += cash
}

const full = (): boolean => refundedA === SOLD_A && refundedB === SOLD_B

export const neverRefundsMoreUnitsThanSold = () => refundedA <= SOLD_A && refundedB <= SOLD_B
export const neverRefundsMoreMoneyThanCollected = () => paid <= net()
/** Las devoluciones parciales suman exactamente el neto al devolver todo. */
export const fullRefundIsExact = () => !full() || paid === net()
export const noNegativeStep = () => !negativeStep
export const taxNeverAboveAmount = () => !taxAboveAmount && taxPaid <= paid
/** La devolución total revierte exactamente el impuesto de la venta. */
export const fullRefundReversesAllTax = () => !full() || taxPaid === taxA() + taxB()
export const extrasNeverAboveSold = () => extrasRestored <= EXTRAS_A
export const fullLineRestoresAllExtras = () => refundedA < SOLD_A || extrasRestored === EXTRAS_A
/** Nunca se entrega más efectivo del cobrado, siempre en denominaciones del turno. */
export const cashNeverAboveCollected = () => cashPaid <= physical() && cashPaid % CASH_UNIT === 0n
export const fullRefundPaysAllPhysicalCash = () => !full() || cashPaid === physical()
