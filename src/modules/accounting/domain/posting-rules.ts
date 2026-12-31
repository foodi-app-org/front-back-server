import { minor, type SaleSettlement } from 'exact-cart-totals'

import { getTaxCategory, isTaxCode } from '../../taxes/domain/tax-catalog'
import { collectionConcept } from './chart'
import {
 AccountingError, businessDate, credit, debit, type DraftLine, type EntryDraft
} from './journal'

/**
 * Pure posting rules: an operation in, a balanced draft out.
 * They never touch storage and never decide amounts on their own: every figure
 * comes from the persisted financial record of the operation.
 */

export interface PaymentFacts {
  id: string
  saleId: string
  sessionId: string
  paymentKind: string
  direction: 'COLLECTION' | 'REFUND'
  amountAppliedMinor: string
  settlementAmountMinor: string
  roundingDeltaMinor: string
  actorId: string
  confirmedAt: string
}

const big = (value: string | null | undefined): bigint => BigInt(value ?? '0')
const settlementMinor = (value: string | null | undefined): bigint => value == null ? 0n : minor(value)

/**
 * TAX-2.4/2.5: tax facts of an operation, read from its PERSISTED snapshot
 * (sale_tax_lines / sale_refund_items), never recalculated with the catalog.
 * Only the family of each code (IVA / INC / NONE) comes from the catalog.
 */
export interface TaxFacts {
  /** orders_statuses.taxEngineVersion; null/0 = sale registered before the tax engine. */
  engineVersion: number | null
  lines: ReadonlyArray<{ taxCode: string, taxMinor: bigint }>
  /** H5: porción de `lines` que corresponde al domicilio propio (orders_statuses.taxDeliveryTotal/Code). */
  delivery?: { taxCode: string, taxMinor: bigint } | null
  /**
   * D-14 (RT-03-02): porción de `lines` causada por líneas en cortesía con impuesto fijo por unidad (bolsa regalada).
   * No se cobró al cliente: el comercio la asume como gasto (Dr OPERATING_EXPENSES / Cr impuesto por pagar).
   */
  courtesy?: ReadonlyArray<{ taxCode: string, taxMinor: bigint }> | null
}

/** Rule applies only to sales registered by the tax engine (version ≥ 1). */
const versioned = (taxes: TaxFacts | null | undefined): taxes is TaxFacts =>
  taxes != null && taxes.engineVersion != null && taxes.engineVersion >= 1

/** Tax per payable concept. A tax amount under a code without family IVA/INC is never silently dropped. */
export function taxByFamily (lines: TaxFacts['lines']): { vat: bigint, inc: bigint } {
  let vat = 0n
  let inc = 0n

  for (const line of lines) {
    if (line.taxMinor < 0n) throw new AccountingError('ACCOUNTING_TAX_NEGATIVE', 'Impuesto negativo en el desglose de la venta')
    if (line.taxMinor === 0n) continue
    const family = isTaxCode(line.taxCode) ? getTaxCategory(line.taxCode).family : null

    if (family === 'IVA') vat += line.taxMinor
    else if (family === 'INC') inc += line.taxMinor
    else throw new AccountingError('ACCOUNTING_TAX_FAMILY', `El impuesto ${line.taxCode} no tiene cuenta por pagar`)
  }

  return { vat, inc }
}

const assertBalanced = (lines: readonly DraftLine[]): void => {
  const debits = lines.reduce((sum, line) => sum + line.debitMinor, 0n)
  const credits = lines.reduce((sum, line) => sum + line.creditMinor, 0n)

  if (debits !== credits) throw new AccountingError('ACCOUNTING_TAX_UNBALANCED', `Asiento con impuestos descuadrado: ${debits} ≠ ${credits}`)
}

/**
 * Sale collection. The payment is the single source of the sale's revenue entry
 * (its SALE_CASH movement is not posted again).
 *
 *   Dr Collection account (cash / pending settlement)   settled amount
 *   Dr|Cr Cash rounding                                 settled - applied
 *   Cr Sales revenue                                    merchandise net
 *   Cr Tips payable                                     tip (belongs to staff)
 *   Cr Delivery revenue                                 merchant's own delivery
 *   Cr Third-party payable                              delivery collected for others
 *   Cr Unclassified charges                             legacy charge of unknown owner
 */
export function saleCollectionEntry (collected: PaymentFacts | readonly PaymentFacts[], settlement: SaleSettlement, taxes?: TaxFacts | null): EntryDraft {
  // PAY-3: a split payment posts ONE entry (one debit per payment; revenue and taxes credited once).
  // A single payment keeps the original draft (same lines, same order → same hash on replay).
  // RT-02-02: orden determinista por id (independiente del orden de llegada) → misma clave y mismo hash en un
  // reintento que reconstruya la lista en otro orden. Con un solo pago no cambia nada.
  // R8: no hay asientos mixtos históricos con la clave anterior (payments[0]); ningún lector del diario
  // busca un asiento SALE_PAYMENT por id de pago (el drill-down de reportes va por saleId).
  const payments: readonly PaymentFacts[] = [...(Array.isArray(collected) ? collected : [collected as PaymentFacts])]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const payment = payments[0]

  if (payment == null) throw new AccountingError('ACCOUNTING_NO_PAYMENT', 'Venta sin cobro')
  if (payments.some(p => p.direction !== 'COLLECTION')) throw new AccountingError('ACCOUNTING_WRONG_DIRECTION', 'No es un cobro')
  if (payments.some(p => p.saleId !== payment.saleId)) {
    throw new AccountingError('ACCOUNTING_SPLIT_SALE', 'Los pagos del asiento pertenecen a ventas distintas')
  }
  const applied = payments.reduce((sum, p) => sum + big(p.amountAppliedMinor), 0n)
  const checkout = settlementMinor(settlement.checkoutTotal)

  if (checkout !== applied) {
    throw new AccountingError('ACCOUNTING_SETTLEMENT_MISMATCH', 'El desglose de la venta no coincide con el pago aplicado')
  }
  const dims = { paymentId: payment.id, saleId: payment.saleId, sessionId: payment.sessionId }
  const posCharge = settlementMinor(settlement.posCharge)
  const classified = settlement.classification === 'CLASSIFIED'
  // deliveryRevenue is the merchant's OWN delivery income. settlement.merchantRevenue is
  // the merchant's TOTAL revenue (merchandise + own delivery) and must not be used here.
  const deliveryRevenue = classified ? settlementMinor(settlement.deliveryRevenue) : 0n
  const thirdParty = classified ? settlementMinor(settlement.thirdPartyPayable) : 0n

  if (classified && deliveryRevenue + thirdParty !== posCharge) {
    throw new AccountingError('ACCOUNTING_DELIVERY_SPLIT', 'El cargo de domicilio no cuadra con su distribución')
  }
  const merchandiseNet = settlementMinor(settlement.merchandiseNet)
  // H16 (RT-05-06): los créditos son mercancía + propina + cargo POS y el débito es el total cobrado; si el desglose
  // no suma ese total se informa la causa real (antes salía como "asiento con impuestos descuadrado").
  // R7: aplica también a ventas sin versión fiscal SIN cambiar qué se acepta: la suma algebraica de los créditos del
  // asiento es siempre mercancía + propina + cargo POS y la de los débitos es lo aplicado (= checkout), así que este
  // chequeo equivale al cuadre de normalizeDraft (ACCOUNTING_UNBALANCED); solo cambia el código de error. Además, el
  // único camino que contabiliza ventas es el registro en línea (sale-payment-registration → recordPayment /
  // recordSplitPayments); no hay backfill, replay ni recordSaleCollection tardío de ventas legacy.
  const settlementSum = merchandiseNet + settlementMinor(settlement.tip) + posCharge

  if (settlementSum !== checkout) {
    throw new AccountingError('ACCOUNTING_SETTLEMENT_INCONSISTENT',
      `El desglose de la venta (mercancía + propina + cargos = ${settlementSum}) no suma el total cobrado (${checkout})`)
  }
  // Sales without engine version keep the original draft (same lines, same order → same hash on replay).
  // merchandiseNet already contains the EXCLUDED tax (it is part of what was collected) and the
  // INCLUDED one: revenue is the base, i.e. merchandiseNet minus every tax of the snapshot.
  const { vat, inc } = versioned(taxes) ? taxByFamily(taxes.lines) : { vat: 0n, inc: 0n }
  // H5: el impuesto del domicilio propio está en `lines` (sale_tax_lines) pero sale de DELIVERY_REVENUE.
  const deliveryTax = versioned(taxes) && taxes.delivery ? taxByFamily([taxes.delivery]) : { vat: 0n, inc: 0n }
  const deliveryTaxTotal = deliveryTax.vat + deliveryTax.inc

  if (deliveryTax.vat > vat || deliveryTax.inc > inc || deliveryTaxTotal > deliveryRevenue) {
    throw new AccountingError('ACCOUNTING_DELIVERY_TAX', 'El impuesto del domicilio no cuadra con el desglose o el domicilio propio')
  }
  // D-14: el impuesto de la cortesía está en `lines` (se paga a la DIAN) pero no salió de lo cobrado: no reduce el
  // ingreso; se debita a gasto. Lo cobrado (checkout = mercancía + propina + cargo POS) no cambia y el asiento cuadra.
  const courtesyTax = versioned(taxes) && taxes.courtesy?.length ? taxByFamily(taxes.courtesy) : { vat: 0n, inc: 0n }
  const courtesyTaxTotal = courtesyTax.vat + courtesyTax.inc

  if (deliveryTax.vat + courtesyTax.vat > vat || deliveryTax.inc + courtesyTax.inc > inc) {
    throw new AccountingError('ACCOUNTING_COURTESY_TAX', 'El impuesto de la cortesía no cuadra con el desglose de la venta')
  }
  const merchandiseTax = vat + inc - deliveryTaxTotal - courtesyTaxTotal

  if (merchandiseTax > merchandiseNet) {
    throw new AccountingError('ACCOUNTING_TAX_EXCEEDS_NET', 'El impuesto de la venta supera el neto de mercancía')
  }
  const revenue = versioned(taxes) ? [
    credit('SALES_REVENUE', merchandiseNet - merchandiseTax, dims),
    credit('TAX_PAYABLE_VAT', vat, dims),
    credit('TAX_PAYABLE_INC', inc, dims)
  ] : [credit('SALES_REVENUE', merchandiseNet, dims)]
  const lines = [
    ...payments.flatMap(p => {
      const own = { paymentId: p.id, saleId: p.saleId, sessionId: p.sessionId }
      const settled = big(p.settlementAmountMinor)

      return [
        debit(collectionConcept(p.paymentKind), settled, own),
        // Cash rounding: DOWN makes settled < applied (the store absorbs it, debit); UP makes settled > applied
        // (the customer pays the difference, `debit` with a negative amount posts it as a credit to 5395).
        debit('CASH_ROUNDING', big(p.amountAppliedMinor) - settled, own)
      ]
    }),
    // D-14: solo ventas con cortesía gravada por unidad; el resto conserva líneas, orden y hash.
    ...(courtesyTaxTotal > 0n ? [debit('OPERATING_EXPENSES', courtesyTaxTotal, dims)] : []),
    ...revenue,
    credit('TIPS_PAYABLE', settlementMinor(settlement.tip), dims),
    credit('DELIVERY_REVENUE', deliveryRevenue - deliveryTaxTotal, dims),
    credit('THIRD_PARTY_PAYABLE', thirdParty, dims),
    // Never infer who owns a legacy charge: park it until someone classifies it.
    credit('UNCLASSIFIED_CHARGES', classified ? 0n : posCharge, dims)
  ]

  if (versioned(taxes)) assertBalanced(lines)

  return {
    sourceType: 'SALE_PAYMENT',
    // Pago mixto: el asiento se identifica por el pago de MENOR id (RT-02-02); los demás no tienen asiento propio (su
    // trazabilidad es el paymentId de su línea de débito). La devolución tiene su propio asiento (refundEntry).
    sourceId: payment.id,
    accountingDate: businessDate(payment.confirmedAt),
    description: 'Venta cobrada',
    createdBy: payment.actorId,
    lines
  }
}

/**
 * Confirmed refund. The refund engine only returns merchandise (never tips or
 * delivery implicitly), so it reverses revenue through Sales returns.
 *
 *   Dr Sales returns
 *   Cr Collection account (cash / pending settlement)
 */
export function refundEntry (returned: PaymentFacts | readonly PaymentFacts[], taxes?: TaxFacts | null): EntryDraft {
  // Venta mixta: un solo asiento (la mercancía se revierte una vez) con un crédito por medio; lo identifica el primer pago.
  const payments: readonly PaymentFacts[] = Array.isArray(returned) ? returned : [returned as PaymentFacts]
  const payment = payments[0]

  if (payment == null) throw new AccountingError('ACCOUNTING_NO_PAYMENT', 'Devolución sin pago')
  if (payments.some(p => p.saleId !== payment.saleId)) throw new AccountingError('ACCOUNTING_SPLIT_SALE', 'Los pagos del asiento pertenecen a ventas distintas')
  if (payments.some(p => p.direction !== 'REFUND')) throw new AccountingError('ACCOUNTING_WRONG_DIRECTION', 'No es una devolución')
  // Devolución comercial (applied) vs efectivo entregado (settled). Solo difieren al revertir un cobro
  // redondeado: la diferencia vuelve a la cuenta 5395, de modo que la venta devuelta queda en cero.
  const applied = payments.reduce((sum, p) => sum + big(p.amountAppliedMinor), 0n)

  if (payments.some(p => big(p.roundingDeltaMinor ?? '0') !== big(p.settlementAmountMinor) - big(p.amountAppliedMinor))) {
    throw new AccountingError('ACCOUNTING_REFUND_ARITHMETIC', 'La devolución no cuadra con su redondeo')
  }
  const dims = { paymentId: payment.id, saleId: payment.saleId, sessionId: payment.sessionId }
  // TAX-2.5: for engine sales, the returned tax reverses its liability; only the base goes to Sales returns.
  const { vat, inc } = versioned(taxes) ? taxByFamily(taxes.lines) : { vat: 0n, inc: 0n }

  if (vat + inc > applied) {
    throw new AccountingError('ACCOUNTING_TAX_EXCEEDS_NET', 'El impuesto devuelto supera el importe de la devolución')
  }
  const returns = versioned(taxes) ? [
    debit('SALES_RETURNS', applied - vat - inc, dims),
    debit('TAX_PAYABLE_VAT', vat, dims),
    debit('TAX_PAYABLE_INC', inc, dims)
  ] : [debit('SALES_RETURNS', applied, dims)]
  const lines = [
    ...returns,
    ...payments.flatMap(p => {
      const own = { paymentId: p.id, saleId: p.saleId, sessionId: p.sessionId }
      const settled = big(p.settlementAmountMinor)

      return [credit(collectionConcept(p.paymentKind), settled, own), credit('CASH_ROUNDING', big(p.amountAppliedMinor) - settled, own)]
    })
  ]

  if (versioned(taxes)) assertBalanced(lines)

  return {
    sourceType: 'REFUND_PAYMENT',
    sourceId: payment.id,
    accountingDate: businessDate(payment.confirmedAt),
    description: 'Devolución de venta',
    createdBy: payment.actorId,
    lines
  }
}

export interface MovementFacts {
  id: string
  sessionId: string
  registerId?: string | null
  type: string
  direction: 'IN' | 'OUT'
  amountMinor: string
  paymentId?: string | null
  actorId: string
  createdAt: string
  reason?: string | null
  /** R7.02: SUPPLIER_PAYMENT exige clasificación explícita (ver SUPPLIER_PAYMENT_CONCEPTS). */
  accountingConcept?: string | null
}

/**
 * R7.02 (ACC-16): sin módulo de compras no hay cuenta por pagar que cancelar; debitar 2205 dejaría
 * Proveedores con saldo deudor. El pago a proveedor se clasifica como gasto o como anticipo.
 */
export const SUPPLIER_PAYMENT_CONCEPTS = ['OPERATING_EXPENSES', 'SUPPLIER_ADVANCES'] as const

/** Counterpart of a cash movement that is not tied to a payment. */
/**
 * RT-02-04: dirección de cada movimiento sin pago, el mismo contrato que fija cash-operations (MANUAL, payout,
 * propinas, cierre). Una dirección distinta invertiría el asiento (p. ej. EXPENSE IN reduciría el gasto).
 */
const MOVEMENT_DIRECTION: Readonly<Record<string, 'IN' | 'OUT'>> = {
  MANUAL_IN: 'IN',
  MANUAL_OUT: 'OUT',
  EXPENSE: 'OUT',
  SUPPLIER_PAYMENT: 'OUT',
  DELIVERY_PAYOUT: 'OUT',
  TIP_PAYOUT: 'OUT',
  CASH_DROP: 'OUT',
  CLOSING_TRANSFER: 'OUT'
}
const MOVEMENT_COUNTERPART = {
  // Cash brought in or taken out without a sale: a transfer, never income or expense.
  MANUAL_IN: 'CASH_IN_TRANSIT',
  MANUAL_OUT: 'CASH_IN_TRANSIT',
  EXPENSE: 'OPERATING_EXPENSES',
  // Pays delivery money that was collected on behalf of a third party.
  DELIVERY_PAYOUT: 'THIRD_PARTY_PAYABLE',
  // R6.03: pays tips collected for staff (Dr 2380 / Cr 1105).
  TIP_PAYOUT: 'TIPS_PAYABLE',
  // Security drops and end-of-shift transfers move cash to the safe; nothing is lost.
  CASH_DROP: 'CASH_SAFE',
  CLOSING_TRANSFER: 'CASH_SAFE'
} as const

/**
 * Cash movement without a payment. Movements linked to a payment (SALE_CASH,
 * REFUND_CASH) return null: the payment entry already accounts for them.
 * REVERSAL is handled by reversing the original entry, not here.
 */
export function cashMovementEntry (movement: MovementFacts): EntryDraft | null {
  if (movement.paymentId) return null
  if (movement.type === 'REVERSAL') return null
  const counterpart = movement.type === 'SUPPLIER_PAYMENT'
    ? supplierPaymentConcept(movement.accountingConcept)
    : MOVEMENT_COUNTERPART[movement.type as keyof typeof MOVEMENT_COUNTERPART]

  if (!counterpart) throw new AccountingError('ACCOUNTING_UNMAPPED_MOVEMENT', `Movimiento sin regla contable: ${movement.type}`)
  const amount = big(movement.amountMinor)

  // RT-02-04: mismo contrato que cash-state.nextBalance (INVALID_AMOUNT): el importe es estrictamente positivo.
  if (amount <= 0n) throw new AccountingError('ACCOUNTING_MOVEMENT_AMOUNT', 'El movimiento de caja debe ser positivo')
  if (MOVEMENT_DIRECTION[movement.type] !== movement.direction) {
    throw new AccountingError('ACCOUNTING_MOVEMENT_DIRECTION', `Dirección ${movement.direction} inválida para ${movement.type}`)
  }
  const signed = movement.direction === 'IN' ? amount : -amount
  const dims = { movementId: movement.id, sessionId: movement.sessionId, registerId: movement.registerId ?? null }

  return {
    sourceType: 'CASH_MOVEMENT',
    sourceId: movement.id,
    accountingDate: businessDate(movement.createdAt),
    description: movementDescription(movement.type),
    createdBy: movement.actorId,
    lines: [
      debit('COLLECTION_CASH', signed, { ...dims, memo: movement.reason ?? null }),
      credit(counterpart, signed, dims)
    ]
  }
}

function supplierPaymentConcept (concept: string | null | undefined): typeof SUPPLIER_PAYMENT_CONCEPTS[number] {
  const allowed = SUPPLIER_PAYMENT_CONCEPTS.find(item => item === concept)

  if (!allowed) throw new AccountingError('ACCOUNTING_SUPPLIER_PAYMENT_UNCLASSIFIED', 'Clasifica el pago a proveedor como gasto o anticipo')

  return allowed
}

const movementDescription = (type: string): string => ({
  MANUAL_IN: 'Ingreso de efectivo a caja',
  MANUAL_OUT: 'Retiro de efectivo de caja',
  EXPENSE: 'Gasto pagado en efectivo',
  SUPPLIER_PAYMENT: 'Pago a proveedor en efectivo',
  DELIVERY_PAYOUT: 'Pago de domicilio a tercero',
  TIP_PAYOUT: 'Pago de propinas a empleado',
  CASH_DROP: 'Retiro de seguridad a caja fuerte',
  CLOSING_TRANSFER: 'Traslado de efectivo al cierre'
} as Record<string, string>)[type] ?? 'Movimiento de caja'

/**
 * C10: fecha contable desde la que un sobrante de caja se reconoce como ingreso no operacional
 * (`CASH_SURPLUS`) en vez de reducir el gasto de faltantes (`CASH_OVER_SHORT`). La regla depende solo de
 * la fecha contable del propio hecho, así que reintentar una apertura o un cierre anterior reproduce el
 * mismo asiento y la misma huella. Debe ser igual o posterior a la fecha real de despliegue.
 */
export const CASH_SURPLUS_INCOME_FROM = '2026-12-05'

/** Concepto de una diferencia de caja: faltante (< 0) siempre al gasto; sobrante según la fecha de corte. */
export const cashVarianceConcept = (variance: bigint, accountingDate: string): 'CASH_OVER_SHORT' | 'CASH_SURPLUS' =>
  variance > 0n && accountingDate >= CASH_SURPLUS_INCOME_FROM ? 'CASH_SURPLUS' : 'CASH_OVER_SHORT'

export interface OpeningFacts {
  sessionId: string
  registerId: string
  source: 'PREVIOUS_SESSION' | 'TREASURY' | 'OTHER_DOCUMENTED'
  openingMinor: string
  /** Counted - retained by the previous session (PREVIOUS_SESSION only). */
  openingVarianceMinor: string | null
  actorId: string
  openedAt: string
}

/**
 * Opening a session is never income. What it means depends on where the cash came from:
 * - PREVIOUS_SESSION: the cash never left the drawer; only a count difference is recorded.
 * - TREASURY: cash moves from the safe into the drawer.
 * - OTHER_DOCUMENTED: cash arrives through a documented transfer.
 */
export function openingEntry (opening: OpeningFacts): EntryDraft | null {
  const dims = { sessionId: opening.sessionId, registerId: opening.registerId }
  const base = {
    sourceType: 'CASH_OPENING' as const,
    sourceId: opening.sessionId,
    accountingDate: businessDate(opening.openedAt),
    createdBy: opening.actorId
  }

  if (opening.source === 'PREVIOUS_SESSION') {
    const variance = big(opening.openingVarianceMinor)

    if (variance === 0n) return null

    return {
      ...base,
      description: 'Diferencia de conteo en la apertura',
      lines: [debit('COLLECTION_CASH', variance, dims), credit(cashVarianceConcept(variance, base.accountingDate), variance, dims)]
    }
  }
  const amount = big(opening.openingMinor)

  if (amount === 0n) return null
  const counterpart = opening.source === 'TREASURY' ? 'CASH_SAFE' : 'CASH_IN_TRANSIT'

  return {
    ...base,
    description: opening.source === 'TREASURY' ? 'Base de caja desde tesorería' : 'Base de caja por traslado documentado',
    lines: [debit('COLLECTION_CASH', amount, dims), credit(counterpart, amount, dims)]
  }
}

export interface ClosingFacts {
  sessionId: string
  registerId: string
  /** Counted - expected. Negative is a shortage. */
  varianceMinor: string
  actorId: string
  closedAt: string
}

/**
 * Recognizes an approved closing difference. Called only when the session is
 * finalized, i.e. after the count and any required approval.
 *   Shortage: Dr Cash over/short, Cr Cash.   Surplus: Dr Cash, Cr Cash surplus (income) from
 *   CASH_SURPLUS_INCOME_FROM; before that date, Cr Cash over/short (the previous rule).
 */
export function closingVarianceEntry (closing: ClosingFacts): EntryDraft | null {
  const variance = big(closing.varianceMinor)

  if (variance === 0n) return null
  const dims = { sessionId: closing.sessionId, registerId: closing.registerId }
  const accountingDate = businessDate(closing.closedAt)

  return {
    sourceType: 'CASH_CLOSING_VARIANCE',
    sourceId: closing.sessionId,
    accountingDate,
    description: variance < 0n ? 'Faltante de caja aprobado al cierre' : 'Sobrante de caja aprobado al cierre',
    createdBy: closing.actorId,
    lines: [debit('COLLECTION_CASH', variance, dims), credit(cashVarianceConcept(variance, accountingDate), variance, dims)]
  }
}

/** Un cobro visto por la corrección de su medio: lo aplicado a la venta y lo que de verdad se movió. */
export interface CorrectedPaymentFacts { paymentId: string, paymentKind: string, amountAppliedMinor: string, settlementAmountMinor: string }

export interface PaymentCorrectionFacts {
  correctionId: string
  saleId: string
  saleReference: string
  sessionId: string
  registerId: string
  actorId: string
  at: string
  previous: CorrectedPaymentFacts
  next: CorrectedPaymentFacts
  /** Turno ya cerrado: su diferencia de cierre y la fecha en que se reconoció. null = el turno sigue abierto. */
  closed: { varianceMinor: bigint, closedAt: string } | null
}

/**
 * Corrección del medio de pago. La venta, su ingreso y sus impuestos no cambian: solo dónde quedó el dinero.
 *   Dr cuenta del medio correcto / Cr cuenta del medio anterior / Dr|Cr redondeo.
 * Con el turno cerrado, la parte en efectivo va contra el faltante o sobrante que ese cierre ya reconoció: el efectivo de
 * 1105 se contó y es real, así que no se vuelve a mover.
 */
export function paymentCorrectionEntry (facts: PaymentCorrectionFacts): EntryDraft {
  const { previous, next, closed } = facts

  if (previous.amountAppliedMinor !== next.amountAppliedMinor) throw new AccountingError('ACCOUNTING_CORRECTION_AMOUNT', 'La corrección del medio de pago no cambia el valor de la venta')
  const concept = (kind: string): ReturnType<typeof collectionConcept> | ReturnType<typeof cashVarianceConcept> =>
    kind === 'CASH' && closed ? cashVarianceConcept(closed.varianceMinor, businessDate(closed.closedAt)) : collectionConcept(kind)
  const dims = { sessionId: facts.sessionId, registerId: facts.registerId, saleId: facts.saleId }

  return {
    sourceType: 'SALE_CORRECTION',
    sourceId: facts.correctionId,
    accountingDate: businessDate(facts.at),
    description: `Corrección del medio de pago de la venta ${facts.saleReference}`,
    createdBy: facts.actorId,
    lines: [
      debit(concept(next.paymentKind), big(next.settlementAmountMinor), { ...dims, paymentId: next.paymentId }),
      credit(concept(previous.paymentKind), big(previous.settlementAmountMinor), { ...dims, paymentId: previous.paymentId }),
      debit('CASH_ROUNDING', big(previous.settlementAmountMinor) - big(next.settlementAmountMinor), dims)
    ]
  }
}

/** R7.10: destinos válidos de un cargo legacy sin clasificar (2815). */
export const UNCLASSIFIED_CHARGE_TARGETS = ['DELIVERY_REVENUE', 'THIRD_PARTY_PAYABLE', 'TIPS_PAYABLE'] as const
export type UnclassifiedChargeTarget = typeof UNCLASSIFIED_CHARGE_TARGETS[number]

export interface ReclassificationFacts {
  /** Clave de idempotencia de la reclasificación. */
  id: string
  target: string
  amountMinor: bigint
  reason: string
  actorId: string
  createdAt: string
}

/**
 * R7.10: reclasifica cargos cobrados sin dueño conocido con un asiento de ajuste
 * (Dr Cargos por clasificar / Cr destino). El asiento de la venta original no se toca.
 */
export function unclassifiedChargesReclassEntry (facts: ReclassificationFacts): EntryDraft {
  const target = UNCLASSIFIED_CHARGE_TARGETS.find(item => item === facts.target)

  if (!target) throw new AccountingError('ACCOUNTING_RECLASS_TARGET', 'Destino de reclasificación inválido')
  if (facts.amountMinor <= 0n) throw new AccountingError('ACCOUNTING_RECLASS_AMOUNT', 'El importe a reclasificar debe ser positivo')

  return {
    sourceType: 'ADJUSTMENT',
    sourceId: facts.id,
    accountingDate: businessDate(facts.createdAt),
    description: 'Reclasificación de cargos por clasificar',
    createdBy: facts.actorId,
    lines: [
      debit('UNCLASSIFIED_CHARGES', facts.amountMinor, { memo: facts.reason }),
      credit(target, facts.amountMinor)
    ]
  }
}
