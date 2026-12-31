import {
 computeLineTax, minor, moneyNumber, type TaxSummaryRow
} from 'exact-cart-totals'

import type { ProductTaxInput, ResolvedLineTax } from './resolve-line-tax'
import { getTaxCategory } from './tax-catalog'
import type { TaxProfile } from './tax-profile'

/** Impuesto contenido en el domicilio PROPIO de una venta (H5). */
export interface DeliveryTax {
  code: string
  rate: number
  /** Decimales exactos (2): base + amount = ingreso propio por domicilio. */
  base: string
  amount: string
  amountMinor: bigint
}

/** Impuesto de una línea del pedido, tal como lo resolvió la venta. */
export interface CartLineTax {
  code: string
  kind: string
  rate: number | string
}

/**
 * C5: tarifa del domicilio según el pedido, solo si el default de la tienda es de familia IVA.
 * null = el pedido no tiene nada gravado; el default cuando las tarifas gravadas no coinciden.
 */
const followCart = (byDefault: ResolvedLineTax, cartTaxes: ReadonlyArray<CartLineTax>): Pick<ResolvedLineTax, 'code' | 'kind' | 'rate'> | null => {
  if (getTaxCategory(byDefault.code).family !== 'IVA') return byDefault
  const taxed = cartTaxes.filter(tax => tax.kind === 'PERCENT' && Number(tax.rate) > 0)

  if (taxed.length === 0) return null
  const [first] = taxed
  const single = taxed.every(tax => tax.code === first.code && Number(tax.rate) === Number(first.rate))

  return single ? { code: first.code as ResolvedLineTax['code'], kind: 'PERCENT', rate: Number(first.rate) } : byDefault
}

/**
 * H5 (Oficio DIAN 904106/2022): el domicilio PROPIO (posCharge → DELIVERY_REVENUE) es base del impuesto
 * por defecto EFECTIVO de la tienda (producto virtual sin taxCode, tras aplicar el régimen: INC_8 en
 * restaurante, IVA_19 en comercio, NO_GRAVADO si no es responsable). Su precio se toma SIEMPRE como
 * impuesto incluido: el monto cobrado no cambia. Solo con taxEnabled && deliveryTaxable; el domicilio de
 * terceros nunca llega aquí (ownDelivery = settlement.deliveryRevenue). null = sin impuesto.
 *
 * C5 (art. 447 ET: el acarreo integra la base de la operación a la que accede): cuando el default de la
 * tienda es de familia IVA y se conocen los impuestos de las líneas (`cartTaxes`), el domicilio sigue al
 * pedido: sin ninguna línea gravada no causa impuesto; si todas las gravadas comparten tarifa, toma esa;
 * con tarifas mezcladas conserva el default de la tienda (limitación: una sola tarifa por domicilio).
 * Con default INC (restaurante) nada cambia.
 */
export function resolveDeliveryTax (input: {
  store: TaxProfile
  ownDelivery: string | number | null | undefined
  at: Date
  resolve: (input: { product: ProductTaxInput; store: TaxProfile; at: Date }) => ResolvedLineTax | null
  /** Impuesto resuelto de cada línea del pedido; ausente = se usa el default de la tienda (comportamiento previo). */
  cartTaxes?: ReadonlyArray<CartLineTax> | null
}): DeliveryTax | null {
  const { store, at } = input

  if (!store.taxEnabled || !store.deliveryTaxable) return null
  const net = minor(input.ownDelivery ?? 0, 'ownDelivery')

  if (net <= 0n) return null
  const byDefault = input.resolve({ product: { taxCode: null, priceIncludesTax: true }, store, at })
  const resolved = byDefault && input.cartTaxes ? followCart(byDefault, input.cartTaxes) : byDefault

  if (!resolved || resolved.kind !== 'PERCENT' || !(resolved.rate > 0)) return null
  const result = computeLineTax(net, { code: resolved.code, kind: 'PERCENT', rate: resolved.rate, included: true }, 1)

  if (result.amountMinor === 0n) return null

  return { code: resolved.code, rate: resolved.rate, base: result.exact.base, amount: result.exact.amount, amountMinor: result.amountMinor }
}

/**
 * Suma el domicilio al desglose por tarifa (sale_tax_lines): misma clave code/kind/rate → se fusiona
 * en la fila de la mercancía (lines no cambia: el domicilio no es una línea vendida); si no existe,
 * fila nueva con lines = 0. La porción del domicilio queda aparte en la cabecera (taxDeliveryTotal).
 */
export function mergeDeliveryTax (rows: readonly TaxSummaryRow[], delivery: DeliveryTax | null): TaxSummaryRow[] {
  if (!delivery) return [...rows]
  const add = (a: number, b: string) => moneyNumber(minor(a) + minor(b))
  let merged = false
  const out = rows.map(row => {
    if (row.code !== delivery.code || row.kind !== 'PERCENT' || Number(row.rate) !== delivery.rate) return row
    merged = true

    return { ...row, base: add(row.base, delivery.base), tax: add(row.tax, delivery.amount) }
  })

  if (!merged) out.push({ code: delivery.code, kind: 'PERCENT', rate: delivery.rate, base: moneyNumber(minor(delivery.base)), tax: moneyNumber(minor(delivery.amount)), lines: 0 })

  return out
}
