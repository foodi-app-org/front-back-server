/**
 * TAX-2.6: totales del ticket y de la factura por WhatsApp a partir de lo PERSISTIDO de la venta
 * (vista de mapSaleFinancials + desglose de sale_tax_lines). Nunca recalcula con el modo legacy:
 * el `vat` de ProductSold no se suma y el descuento sale de discountType/discountValue persistidos.
 * Función pura.
 */
import { isTaxCode,TAX_CATALOG } from '@modules/taxes/domain/tax-catalog'
import { moneyNumber, productMinor } from 'exact-cart-totals'

/** Subconjunto estructural de mapSaleFinancials(...) que usa el recibo. */
export interface ReceiptFinancialView {
  gross: number
  discountAmount: number
  delivery: number
  tip: number
  payableTotal: number
  breakdownVerified: boolean
  calculated?: { globalDiscountType?: string | null, globalDiscountPercent?: number | null } | null
  tax: { includedTotal: number, addedTotal: number } | null
  /** Settlement of the sale (exact-cart-totals). Only the delivery amounts the ticket prints. */
  settlement?: { externalCharge: string | null, customerTotal: string | null, mode?: string | null, customerFee?: string | null } | null
}

export interface ReceiptTaxRow {
  taxCode: string
  taxKind: string
  rate: number
  base: number
  tax: number
}

export interface ReceiptTaxLine {
  label: string
  base: number
  tax: number
}

export interface ReceiptTotals {
  /** Subtotal cobrable persistido (sin impuesto excluido). */
  subtotal: number
  totalExtras: number
  /** Impuesto excluido cobrado encima (0 en ventas antiguas: nunca se suma el vat legacy). */
  totalVat: number
  /** totalVat rotulado por familia ("IVA:", "INC:"); "Impuestos:" si no se puede atribuir. Σ amount = totalVat. */
  taxAddedRows: Array<{ label: string, amount: number }>
  /** Gross minus the sale discount, exact: the merchandise net the order detail shows. null if not representable (legacy negative data). */
  merchandiseNet: number | null
  totalDiscounts: number
  globalDiscountPercent: number
  globalDiscountValue: number
  delivery: number
  tip: number
  /** Total cobrado = mapSaleFinancials.payableTotal (neto + domicilio + propina). */
  grandTotalAfterGlobalDiscount: number
  taxIncluded: number
  pricesIncludeTax: boolean
  taxLines: ReceiptTaxLine[]
  /** Delivery the customer pays straight to the provider (THIRD_PARTY_DIRECT). Never part of the POS collection. 0 otherwise. */
  externalDelivery: number
  /** What the customer pays in all (collection + external delivery); null unless there is an external delivery. */
  customerTotal: number | null
  /** The merchant bears the delivery (subsidized mode, customer fee 0): the ticket says so without printing the merchant's cost. */
  deliveryCourtesy: boolean
}

/** H11: un monto ausente o no numérico nunca se imprime como 0: el ticket no se emite. */
const fin = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN

  if (!Number.isFinite(n)) throw new Error(`Recibo con monto inválido (${String(value)}): no se imprime`)

  return n
}

/** "IVA 19%", "INC 8%", "Bolsa x$73"; código desconocido → el propio código + tarifa. */
export const receiptTaxLabel = (row: Pick<ReceiptTaxRow, 'taxCode' | 'taxKind' | 'rate'>): string => {
  const category = isTaxCode(row.taxCode) ? TAX_CATALOG[row.taxCode] : null

  if (row.taxKind === 'PER_UNIT') return `${category?.family === 'INC' ? 'INC bolsa' : row.taxCode} x$${fin(row.rate)}`
  if (category && category.family !== 'NONE' && fin(row.rate) > 0) return `${category.family} ${fin(row.rate)}%`

  return category?.label ?? `${row.taxCode} ${fin(row.rate)}%`
}

/**
 * Rótulo del impuesto excluido. sale_tax_lines no distingue incluido/excluido por fila: solo si TODO el
 * impuesto de la venta es excluido (taxIncluded = 0) y el desglose suma exactamente totalVat se rotula por
 * familia (IVA / INC, la bolsa cuenta como INC); en otro caso un único "Impuestos:". Nunca "IVA" para INC.
 */
export function taxAddedRows (totalVat: number, taxIncluded: number, rows: readonly ReceiptTaxRow[]): Array<{ label: string, amount: number }> {
  if (!(totalVat > 0)) return []
  const generic = [{ label: 'Impuestos:', amount: totalVat }]

  if (taxIncluded > 0 || rows.length === 0) return generic
  // R9.09 (MON-3): suma por familia en centavos exactos con el motor (HALF_UP al centavo), sin float.
  const cents = (value: number): bigint => productMinor(value, 1, 'half-up', 'receipt.tax')
  const byFamily = new Map<string, bigint>()

  for (const row of rows) {
    if (!(fin(row.tax) > 0)) continue
    const family = isTaxCode(row.taxCode) ? TAX_CATALOG[row.taxCode].family : null

    if (family !== 'IVA' && family !== 'INC') return generic
    byFamily.set(family, (byFamily.get(family) ?? BigInt(0)) + cents(fin(row.tax)))
  }
  const sum = [...byFamily.values()].reduce((a, b) => a + b, BigInt(0))

  if (sum !== cents(totalVat)) return generic

  return ['IVA', 'INC'].filter(f => byFamily.has(f)).map(f => ({ label: `${f}:`, amount: moneyNumber(byFamily.get(f)!) }))
}

/**
 * Informative row only: a legacy sale with negative amounts or discount > gross must not stop the
 * reprint/WhatsApp (the engine rejects negatives). Not representable → null and the row is omitted.
 */
const merchandiseNetOf = (gross: number, discount: number): number | null => {
  try {
    const net = productMinor(gross, 1, 'half-up', 'receipt.gross') - productMinor(discount, 1, 'half-up', 'receipt.discount')

    return net < BigInt(0) ? null : moneyNumber(net)
  } catch {
    return null
  }
}

export function buildReceiptTotals (view: ReceiptFinancialView, taxSummary: readonly ReceiptTaxRow[] | null): ReceiptTotals {
  const percent = view.breakdownVerified && view.calculated?.globalDiscountType === 'PERCENT'
    ? fin(view.calculated.globalDiscountPercent)
    : 0
  // Sin snapshot fiscal (venta antigua) no hay impuesto que mostrar: 0 explícito, no un monto inválido.
  const taxIncluded = view.tax ? fin(view.tax.includedTotal) : 0
  const totalVat = view.tax ? fin(view.tax.addedTotal) : 0
  const externalDelivery = view.settlement?.externalCharge != null ? fin(view.settlement.externalCharge) : 0

  return {
    subtotal: fin(view.gross),
    totalExtras: 0,
    totalVat,
    taxAddedRows: taxAddedRows(totalVat, taxIncluded, view.tax ? taxSummary ?? [] : []),
    merchandiseNet: merchandiseNetOf(fin(view.gross), fin(view.discountAmount)),
    totalDiscounts: 0,
    globalDiscountPercent: percent,
    globalDiscountValue: fin(view.discountAmount),
    delivery: fin(view.delivery),
    tip: fin(view.tip),
    grandTotalAfterGlobalDiscount: fin(view.payableTotal),
    taxIncluded,
    pricesIncludeTax: taxIncluded > 0,
    externalDelivery,
    deliveryCourtesy: String(view.settlement?.mode ?? '').startsWith('MERCHANT_SUBSIDIZED') && view.settlement?.customerFee != null && fin(view.settlement.customerFee) === 0,
    customerTotal: externalDelivery > 0 && view.settlement?.customerTotal != null ? fin(view.settlement.customerTotal) : null,
    taxLines: (view.tax ? taxSummary ?? [] : []).map(row => ({ label: receiptTaxLabel(row), base: fin(row.base), tax: fin(row.tax) }))
  }
}
