import { formatMinor, minor } from 'exact-cart-totals'
import { getTaxCategory, isTaxCode, type TaxCode } from '@modules/taxes/domain/tax-catalog'

import {
 estimatedTaxMinor, MAX_LINES, MAX_QTY, purchaseFail
} from '../domain/purchase-order'
import {
 type BuyerTaxFacts, type DeductReason, type Destination, destinationMatters, DESTINATIONS, resolvePurchaseLineTax, SUPPLIER_DOC_KINDS, type SupplierDocKind, TAX_TOLERANCE_MINOR
} from '../domain/supplier-invoice'

export interface TaxPreviewLineInput {
  /** Identificador del cliente para casar la respuesta (línea de recepción o unidad). */
  key: string
  qty: number
  unitPrice: string
  taxCode?: string | null
  taxAmount?: string | null
  destination?: Destination | null
}

export interface TaxPreviewLine {
  key: string
  base: string
  /** Impuesto recalculado con la tarifa vigente a la fecha de emisión. */
  computed: string
  /** Impuesto escrito por el usuario (null = se usa el calculado). */
  declared: string | null
  /** Impuesto que se registraría. */
  tax: string
  /** |declarado − calculado|. */
  difference: string
  withinTolerance: boolean
  deductible: string
  nonRecoverable: string
  deductReason: DeductReason
  /** La destinación cambia el tratamiento del impuesto: el registro la exige. */
  destinationRequired: boolean
  /** Código de rechazo que daría el registro para la línea, o null. Con rechazo, su impuesto no entra a los totales. */
  issue: string | null
}

export interface TaxPreview {
  tolerance: string
  subtotal: string
  /** Impuestos válidos (excluye los de líneas rechazadas). */
  tax: string
  deductible: string
  nonRecoverable: string
  /** Impuesto válido cuyo tratamiento espera la destinación. */
  pendingTax: string
  /** Impuesto de líneas que el registro rechazaría; no suma al total. */
  excludedTax: string
  /** Subtotal + impuestos válidos. */
  total: string
  /** Hay rechazos o destinaciones pendientes: el total no es definitivo. */
  provisional: boolean
  /** Responsabilidad de IVA del proveedor a la fecha de emisión; null sin proveedor o sin perfil. */
  supplierVatResponsible: boolean | null
  lines: TaxPreviewLine[]
}

/**
 * Vista previa tributaria de una factura de proveedor, sin escribir nada. Usa exactamente las reglas del registro
 * (`estimatedTaxMinor`, tolerancia `TAX_TOLERANCE_MINOR`, `resolvePurchaseLineTax`); el registro vuelve a validar todo.
 */
export function previewInvoiceTax (
  input: { docKind: SupplierDocKind, issueDate: string, lines: readonly TaxPreviewLineInput[] },
  facts: { buyer: BuyerTaxFacts, supplierVatResponsible: boolean | null, supplierIssue?: string | null }
): TaxPreview {
  if (!SUPPLIER_DOC_KINDS.includes(input.docKind)) purchaseFail('PURCHASE_INVOICE_DOC_KIND_INVALID', 'Tipo de documento inválido')
  if (!Array.isArray(input.lines) || input.lines.length > MAX_LINES) purchaseFail('PURCHASE_INVOICE_TOO_LARGE', `Máximo ${MAX_LINES} líneas`)
  const issueAt = new Date(`${input.issueDate}T12:00:00-05:00`)
  // El registro valida el perfil del proveedor antes que las líneas: su rechazo prevalece en todas (cifras y tolerancia se conservan).
  const supplierIssue = facts.supplierIssue ?? null
  const totals = { base: 0n, tax: 0n, deductible: 0n, nonRecoverable: 0n, pending: 0n, excluded: 0n }
  let provisional = false
  const lines = input.lines.map((line): TaxPreviewLine => {
    const empty = (issue: string): TaxPreviewLine => {
      provisional = true

      return {
        key: line.key, base: '0.00', computed: '0.00', declared: null, tax: '0.00', difference: '0.00', withinTolerance: true,
        deductible: '0.00', nonRecoverable: '0.00', deductReason: 'NO_TAX', destinationRequired: false, issue
      }
    }

    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) return empty('PURCHASE_LINE_QTY_INVALID')
    let unitPriceMinor: bigint

    try { unitPriceMinor = minor(String(line.unitPrice ?? '').trim(), 'unitPrice') } catch { return empty('PURCHASE_LINE_PRICE_INVALID') }
    if (unitPriceMinor < 0n) return empty('PURCHASE_LINE_PRICE_INVALID')
    const taxCode = (line.taxCode ?? '').trim() || null

    if (taxCode !== null && !isTaxCode(taxCode)) return empty('PURCHASE_LINE_TAX_INVALID')
    const chosen = line.destination ?? null

    if (chosen !== null && !DESTINATIONS.includes(chosen)) return empty('PURCHASE_LINE_DESTINATION_INVALID')
    const baseMinor = unitPriceMinor * BigInt(line.qty)
    const computed = estimatedTaxMinor(taxCode as TaxCode | null, baseMinor, line.qty, issueAt)
    const raw = (line.taxAmount ?? '').trim()
    let declared: bigint | null = null

    if (raw) {
      try { declared = minor(raw, 'taxAmount') } catch { return empty('PURCHASE_LINE_TAX_AMOUNT_INVALID') }
      if (declared < 0n) return empty('PURCHASE_LINE_TAX_AMOUNT_INVALID')
    }
    const taxMinor = declared ?? computed
    const difference = declared === null ? 0n : (declared > computed ? declared - computed : computed - declared)
    const withinTolerance = difference <= TAX_TOLERANCE_MINOR
    const family = taxCode ? getTaxCategory(taxCode as TaxCode).family : 'NONE'
    const destinationRequired = destinationMatters({ buyer: facts.buyer, docKind: input.docKind, family, taxMinor })
    const issue = supplierIssue ?? (!withinTolerance
      ? 'PURCHASE_TAX_MISMATCH'
      : family === 'IVA' && taxMinor > 0n && facts.supplierVatResponsible === false ? 'PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE' : null)
    // Sin destinación, solo se resuelve el tratamiento si no depende de ella (mismo valor por defecto que el registro).
    const pendingDestination = chosen === null && destinationRequired
    const resolved = pendingDestination
      ? { deductibleMinor: 0n, nonRecoverableMinor: 0n, reason: 'PENDING_DESTINATION' as const }
      : resolvePurchaseLineTax({ buyer: facts.buyer, docKind: input.docKind, family, destination: chosen ?? 'TAXED', taxMinor })

    totals.base += baseMinor
    if (issue !== null) {
      // Un impuesto que el registro rechazaría no es válido: no suma, no se descuenta ni va al costo.
      totals.excluded += taxMinor
      provisional = true
    } else {
      totals.tax += taxMinor
      totals.deductible += resolved.deductibleMinor
      totals.nonRecoverable += resolved.nonRecoverableMinor
      if (pendingDestination) { totals.pending += taxMinor; provisional = true }
    }

    return {
      key: line.key,
      base: formatMinor(baseMinor),
      computed: formatMinor(computed),
      declared: declared === null ? null : formatMinor(declared),
      tax: formatMinor(taxMinor),
      difference: formatMinor(difference),
      withinTolerance,
      deductible: formatMinor(issue === null ? resolved.deductibleMinor : 0n),
      nonRecoverable: formatMinor(issue === null ? resolved.nonRecoverableMinor : 0n),
      deductReason: resolved.reason,
      destinationRequired,
      issue
    }
  })

  return {
    tolerance: formatMinor(TAX_TOLERANCE_MINOR),
    subtotal: formatMinor(totals.base),
    tax: formatMinor(totals.tax),
    deductible: formatMinor(totals.deductible),
    nonRecoverable: formatMinor(totals.nonRecoverable),
    pendingTax: formatMinor(totals.pending),
    excludedTax: formatMinor(totals.excluded),
    total: formatMinor(totals.base + totals.tax),
    provisional,
    supplierVatResponsible: supplierIssue === null ? facts.supplierVatResponsible : null,
    lines
  }
}
