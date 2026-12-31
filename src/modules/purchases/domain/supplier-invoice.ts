import type { TaxFamily } from '@modules/taxes/domain/tax-catalog'

import { purchaseFail } from './purchase-order'

/**
 * Factura de proveedor (roadmap 07 §45.5, §46). Reglas puras; todas las decisiones tributarias son
 * [VALIDAR CONTADOR] y quedan congeladas en la factura con su motivo.
 */
export const SUPPLIER_DOC_KINDS = ['ELECTRONIC_INVOICE', 'SUPPORT_DOCUMENT', 'EQUIVALENT_DOCUMENT', 'POS_TICKET'] as const
export type SupplierDocKind = typeof SUPPLIER_DOC_KINDS[number]
/** R15: solo la factura electrónica, el documento soporte y el equivalente con adquirente identificado soportan descontables. */
export const DOC_KINDS_SUPPORTING_DEDUCTION: ReadonlySet<SupplierDocKind> = new Set(['ELECTRONIC_INVOICE', 'SUPPORT_DOCUMENT', 'EQUIVALENT_DOCUMENT'])

/** Destinación de la compra. COMMON_USE (prorrateo, art. 490) no está validado: se rechaza hasta tener la regla. */
export const DESTINATIONS = ['TAXED', 'EXEMPT', 'EXCLUDED'] as const
export type Destination = typeof DESTINATIONS[number]

export type DeductReason =
  | 'DEDUCTIBLE'
  | 'NO_TAX'
  | 'DOC_NOT_SUPPORTING'
  | 'NOT_VAT_FAMILY'
  | 'BUYER_NOT_VAT_RESPONSIBLE'
  | 'RESTAURANT_INC'
  | 'EXCLUDED_DESTINATION'
  /** Solo vista previa: el tratamiento depende de la destinación y aún no se eligió. */
  | 'PENDING_DESTINATION'

export interface BuyerTaxFacts {
  vatResponsible: boolean
  activity: 'RESTAURANT_INC' | 'RETAIL_IVA' | null
  isFranchise: boolean
}

/** Tolerancia entre el impuesto facturado y el recalculado con la tarifa vigente, por línea (1 peso) [VALIDAR CONTADOR]. */
export const TAX_TOLERANCE_MINOR = 100n

/** §46.4: qué parte del impuesto facturado es descontable y qué parte es costo. */
export function resolvePurchaseLineTax (input: { buyer: BuyerTaxFacts, docKind: SupplierDocKind, family: TaxFamily, destination: Destination, taxMinor: bigint }): { deductibleMinor: bigint, nonRecoverableMinor: bigint, reason: DeductReason } {
  const all = (reason: DeductReason) => ({ deductibleMinor: 0n, nonRecoverableMinor: input.taxMinor, reason })

  if (input.taxMinor === 0n) return { deductibleMinor: 0n, nonRecoverableMinor: 0n, reason: 'NO_TAX' }
  if (!DOC_KINDS_SUPPORTING_DEDUCTION.has(input.docKind)) return all('DOC_NOT_SUPPORTING')
  if (input.family !== 'IVA') return all('NOT_VAT_FAMILY')
  if (!input.buyer.vatResponsible) return all('BUYER_NOT_VAT_RESPONSIBLE')
  if (input.buyer.activity === 'RESTAURANT_INC' && !input.buyer.isFranchise) return all('RESTAURANT_INC')
  if (input.destination === 'EXCLUDED') return all('EXCLUDED_DESTINATION')

  return { deductibleMinor: input.taxMinor, nonRecoverableMinor: 0n, reason: 'DEDUCTIBLE' }
}

/**
 * La destinación cambia el tratamiento solo si el resultado con destino gravado difiere del excluido
 * (IVA con documento que soporta descuento, comprador responsable y sin INC de restaurante). En otro caso es irrelevante.
 * Se deriva de `resolvePurchaseLineTax` para no duplicar sus reglas.
 */
export function destinationMatters (input: Omit<Parameters<typeof resolvePurchaseLineTax>[0], 'destination'>): boolean {
  const taxed = resolvePurchaseLineTax({ ...input, destination: 'TAXED' })
  const excluded = resolvePurchaseLineTax({ ...input, destination: 'EXCLUDED' })

  return taxed.deductibleMinor !== excluded.deductibleMinor
}

/** El impuesto facturado manda si difiere del recalculado dentro de la tolerancia; si no, se rechaza para revisión. */
export function checkInvoicedTax (declaredMinor: bigint, computedMinor: bigint, lineNo: number): void {
  const diff = declaredMinor > computedMinor ? declaredMinor - computedMinor : computedMinor - declaredMinor

  if (diff > TAX_TOLERANCE_MINOR) {
    purchaseFail('PURCHASE_TAX_MISMATCH', `Línea ${lineNo}: el impuesto facturado no coincide con la tarifa vigente (diferencia mayor a $1). Revisa la tarifa o la factura`)
  }
}

/** División con signo, half-up alejándose de cero (simétrica): el reparto de un Δ negativo es el espejo del positivo. */
export function signedDivHalfUp (numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('denominador inválido')
  const negative = numerator < 0n
  const abs = negative ? -numerator : numerator
  const quotient = (abs * 2n + denominator) / (denominator * 2n)

  return negative ? -quotient : quotient
}

/**
 * §45.5: Δ = costo capitalizable facturado − costo provisional de la recepción. La parte de las unidades que
 * siguen en existencia (aprox. min(qty, existencia), [VALIDAR CONTADOR]) ajusta el inventario; la de las ya
 * salidas va al costo de ventas del periodo de la factura. El inventario nunca queda con valor negativo.
 */
export function splitCostDelta (deltaMinor: bigint, qty: number, qtyOnHand: number, layerValueMinor: bigint): { inStockMinor: bigint, soldMinor: bigint } {
  if (!Number.isSafeInteger(qty) || qty <= 0) purchaseFail('PURCHASE_LINE_QTY_INVALID', 'La cantidad facturada debe ser un entero positivo')
  if (!Number.isSafeInteger(qtyOnHand) || qtyOnHand < 0 || layerValueMinor < 0n) purchaseFail('VALUATION_STATE_INVALID', 'La existencia o el valor del inventario no son válidos')
  const inStockQty = Math.max(0, Math.min(qty, qtyOnHand))
  let inStockMinor = inStockQty === 0 ? 0n : signedDivHalfUp(deltaMinor * BigInt(inStockQty), BigInt(qty))

  if (layerValueMinor + inStockMinor < 0n) inStockMinor = -layerValueMinor

  return { inStockMinor, soldMinor: deltaMinor - inStockMinor }
}

/**
 * Devolución física al proveedor: las unidades salen al costo de compra acreditado. Si vacían la existencia sale todo
 * el valor de la capa (no quedan unidades que lo respalden). Si quedan unidades y ese costo consumiría todo su valor,
 * salen al promedio, para que las que quedan conserven el suyo. La diferencia va al costo de ventas, como la parte sin
 * existencia de `splitCostDelta` [VALIDAR CONTADOR].
 */
export function splitReturnCost (costMinor: bigint, qty: number, qtyOnHand: number, layerValueMinor: bigint): { inStockMinor: bigint, soldMinor: bigint } {
  let inStockMinor = costMinor

  if (qty === qtyOnHand) inStockMinor = layerValueMinor
  else if (qty < qtyOnHand && costMinor >= layerValueMinor) inStockMinor = signedDivHalfUp(layerValueMinor * BigInt(qty), BigInt(qtyOnHand))

  return { inStockMinor, soldMinor: costMinor - inStockMinor }
}

/** Vencimiento = emisión + plazo del proveedor (días calendario). */
export function dueDateOf (issueDate: string, termDays: number): string {
  const date = new Date(`${issueDate}T00:00:00Z`)

  date.setUTCDate(date.getUTCDate() + termDays)

  return date.toISOString().slice(0, 10)
}
