/**
 * Lectura de cada línea vendida para los comprobantes: una sola implementación
 * de las reglas del ticket (precio vendido, cortesía, opciones, extras,
 * descuento, impuesto cobrado encima y neto), compartida por la impresora y el
 * comprobante de WhatsApp. Puro: sin I/O.
 */
import { toFiniteNumber as num } from '@shared/utils/money-format'

import { receiptTaxLabel } from './receipt-totals'

export interface ReceiptLineTax { code: string; kind: string; rate: number; amount: number; included: boolean }

/** Per-line financials from exact-cart-totals (includeLines). Only the fields the ticket prints. */
export interface ReceiptLineDetail {
  unitPrice?: number
  quantity?: number
  free?: boolean
  originalProductTotal?: number | null
  courtesyAmount?: number | null
  productGross?: number
  /** Gross of the line with its extras (what the customer sees): base of the printed discount %. */
  lineSubtotal?: number
  commercialDiscountAmount?: number
  /** Settled line amount (product + extras - discounts + added tax), as the order detail shows it. */
  netTotal?: number
  /** Tax snapshot of the line; only a tax charged on top is printed per line. */
  tax?: ReceiptLineTax | null
  /** `tax` only on extras taxed apart: its amount is part of `netTotal`, not of the line `tax`. */
  extras?: ReadonlyArray<{ quantity?: number; gross?: number; tax?: ReceiptLineTax | null }>
}

export interface ResolvedReceiptLine {
  name: string
  sku: string | null
  quantity: number
  /** Precio unitario vendido (no el del catálogo cuando hay detalle liquidado). */
  unitPrice: number
  /** Bruto del producto (sin extras); 0 en cortesías. */
  gross: number
  free: boolean
  /** Valor original de la cortesía ("antes $X"). */
  courtesyOriginal: number
  options: Array<{ name: string, choices: string[] }>
  extras: Array<{ name: string, quantity: number, gross: number }>
  note: string | null
  /** Descuento comercial de la línea (propio + global asignado) y su % sobre el bruto con extras. */
  discount: number
  discountPercent: number
  /** Impuestos cobrados encima (línea y extras gravados aparte), ya rotulados. */
  taxes: Array<{ label: string, amount: number }>
  /** Neto liquidado; solo cuando difiere del bruto (si no, no aporta información). */
  netTotal: number | null
}

const flagged = (value: unknown): boolean => value === true || value === 1 || value === '1'
const chargedTax = (tax: ReceiptLineTax | null | undefined, courtesyPerUnit: boolean): { label: string, amount: number } | null => {
  if (!tax || tax.included || courtesyPerUnit || !(num(tax.amount) > 0)) return null

  return { label: receiptTaxLabel({ taxCode: tax.code, taxKind: tax.kind, rate: tax.rate }), amount: num(tax.amount) }
}

/**
 * Línea del carrito + su detalle liquidado → lo que muestra el comprobante.
 * @param shop Fila del carrito (products, cantProducts, comments, free).
 * @param detail Detalle de exact-cart-totals alineado con la fila (puede faltar en ventas antiguas).
 */
export const resolveReceiptLine = (shop: any, detail?: ReceiptLineDetail): ResolvedReceiptLine => {
  const product = shop?.products ?? {}
  const quantity = num(detail?.quantity ?? shop?.cantProducts, 1)
  const unitPrice = num(detail?.unitPrice ?? product?.ProPrice, 0)
  const free = detail?.free ?? (flagged(shop?.free) || flagged(product?.free))
  const gross = num(detail?.productGross, free ? 0 : unitPrice * quantity)
  const sku = typeof product?.pCode === 'string' && product.pCode.trim() ? product.pCode.trim() : null
  const optionals: any[] = Array.isArray(product?.dataOptional) ? product.dataOptional : []
  const extras: any[] = Array.isArray(product?.dataExtra) ? product.dataExtra : []
  const discount = num(detail?.commercialDiscountAmount, 0)
  const discountBase = num(detail?.lineSubtotal, 0)
  const taxes: Array<{ label: string, amount: number }> = []
  // The engine charges the per-unit tax of a courtesy to the merchant: it is not part of the line.
  const lineTax = chargedTax(detail?.tax, free && detail?.tax?.kind === 'PER_UNIT')

  if (lineTax) taxes.push(lineTax)
  // Extras taxed apart: the engine always charges their excluded tax (never borne by the merchant) into netTotal.
  for (const extra of detail?.extras ?? []) {
    const extraTax = chargedTax(extra?.tax, false)

    if (extraTax) taxes.push(extraTax)
  }
  const net = detail?.netTotal !== undefined && detail.netTotal !== null ? num(detail.netTotal) : null
  const note = typeof shop?.comments === 'string' ? shop.comments.trim() : ''

  return {
    name: String(product?.pName ?? 'Producto'),
    sku,
    quantity,
    unitPrice,
    gross,
    free,
    courtesyOriginal: free ? num(detail?.originalProductTotal ?? detail?.courtesyAmount, unitPrice * quantity) : 0,
    options: optionals.map(optional => ({
      name: String(optional?.OptionalProName ?? 'Opción'),
      choices: (Array.isArray(optional?.ExtProductFoodsSubOptionalAll) ? optional.ExtProductFoodsSubOptionalAll : [])
        .map((sub: any) => sub?.OptionalSubProName)
        .filter(Boolean)
        .map(String)
    })),
    extras: extras.map((extra, i) => {
      const extraQuantity = num(detail?.extras?.[i]?.quantity ?? extra?.quantity, 1)

      return {
        name: String(extra?.extraName ?? 'Extra'),
        quantity: extraQuantity,
        gross: num(detail?.extras?.[i]?.gross, num(extra?.newExtraPrice ?? extra?.extraPrice, 0) * extraQuantity)
      }
    }),
    note: note || null,
    discount,
    // Own + global discount over the gross the customer sees (product + extras), capped at 100 %.
    discountPercent: discount > 0 && discountBase > 0 ? Math.min(100, Math.round((discount / discountBase) * 10000) / 100) : 0,
    taxes,
    netTotal: net !== null && Math.round(net * 100) !== Math.round(gross * 100) ? net : null
  }
}

/** Valor de las cortesías de la venta, parte del "¡Ahorraste…!". */
export const receiptCourtesySavings = (details: ReadonlyArray<ReceiptLineDetail | undefined>): number =>
  details.reduce((sum, line) => sum + (line?.free ? num(line?.courtesyAmount ?? line?.originalProductTotal, 0) : 0), 0)
