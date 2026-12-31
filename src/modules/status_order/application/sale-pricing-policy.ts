/** Validation at the write boundary. The actual commercial math belongs to exact-cart-totals. */
export type Discount = { type: 'PERCENT' | 'AMOUNT'; value: number }

/**
 * RT-06-04: dato de la venta inválido (importe, cantidad, descuento, producto inexistente). Se lanza antes del
 * commit: register-sale lo devuelve como rechazo definitivo, nunca como "Verifica el pago original" (ambiguo).
 */
export class SaleValidationError extends Error {
  /** `code`: tipo del error de respuesta (por defecto `sale.validation`). */
  constructor (message: string, readonly code?: string) {
    super(message)
    this.name = 'SaleValidationError'
  }
}

/** No implicit rounding or locale coercion at the API/database boundary. */
export function cents(value: unknown, label: string): bigint {
  if (typeof value !== 'number' && typeof value !== 'string') throw new SaleValidationError(`${label}: invalid money`)
  const raw = String(value).trim()

  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new SaleValidationError(`${label}: expected a non-negative amount with at most two decimals`)
  const [whole, fraction = ''] = raw.split('.')
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))

  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new SaleValidationError(`${label}: amount exceeds supported range`)

  return amount
}

export function money(value: unknown, label: string): number {
  const minor = cents(value, label)
  const result = Number(minor) / 100

  if (cents(result, label) !== minor) throw new SaleValidationError(`${label}: amount cannot be represented by the numeric DTO`)

  return result
}

export function normalizeSaleDiscount(raw: unknown): Discount | null {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new SaleValidationError('Invalid sale discount')
  const { type, value } = raw as { type?: unknown; value?: unknown }

  if (type !== 'PERCENT' && type !== 'AMOUNT') throw new SaleValidationError('Invalid discount type')
  const amount = money(value, 'discount.value')

  if (type === 'PERCENT' && amount > 100) throw new SaleValidationError('Discount percentage exceeds 100')

  return { type, value: amount }
}

/** D-12 (RT-06-02): cortesía o descuento por encima del umbral sin `orders.approve`. */
export const SALE_DISCOUNT_FORBIDDEN = 'SALE_DISCOUNT_FORBIDDEN'
/** Umbral por defecto de StoreSettings.maxDiscountPercent (descuento que aplica quien solo tiene orders.create). */
export const DEFAULT_MAX_DISCOUNT_PERCENT = 10

/** Valor guardado → % con a lo sumo 2 decimales, truncado hacia abajo (más estricto); inválido → default. */
export function parseMaxDiscountPercent(raw: unknown): number {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return DEFAULT_MAX_DISCOUNT_PERCENT

  // toFixed(6) absorbs binary noise (0.29·100 = 28.999…) before truncating to whole basis points.
  return Math.floor(Number((value * 100).toFixed(6))) / 100
}

export type DiscountAuthority = { canApprove: boolean; maxPercent: number }

/** R1: qué tiene la venta y qué hacer (el POS lo muestra tal cual). */
const DISCOUNT_FORBIDDEN_HELP = (what: string): string =>
  `Esta venta tiene ${what}. Quítalo o pide a un usuario con permiso para aprobar descuentos que la registre`

/**
 * D-12: sin `orders.approve` no hay cortesías ni descuento global por encima de `maxPercent`.
 * AMOUNT se compara como % de `eligibleMinor` (centavos) en enteros: amount/eligible·100 > max ⇔
 * amount·10000 > max·100·eligible. Sin `eligibleMinor` (antes de calcular el precio) AMOUNT se omite.
 */
export function assertDiscountAuthority(authority: DiscountAuthority, sale: { hasFree: boolean; discount: Discount | null; eligibleMinor?: bigint }): void {
  if (authority.canApprove) return
  if (sale.hasFree) throw new SaleValidationError(DISCOUNT_FORBIDDEN_HELP('una cortesía'), SALE_DISCOUNT_FORBIDDEN)
  const { discount } = sale

  if (!discount || discount.value === 0) return
  const capBasisPoints = cents(authority.maxPercent, 'maxDiscountPercent')
  const exceeds = discount.type === 'PERCENT'
    ? cents(discount.value, 'discount.value') > capBasisPoints
    : sale.eligibleMinor != null && cents(discount.value, 'discount.value') * 10_000n > capBasisPoints * sale.eligibleMinor

  if (exceeds) {
    throw new SaleValidationError(DISCOUNT_FORBIDDEN_HELP(`un descuento mayor al ${authority.maxPercent} % permitido`), SALE_DISCOUNT_FORBIDDEN)
  }
}

export function positiveQuantity(value: unknown, label: string): number {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') throw new SaleValidationError(`${label}: invalid quantity`)
  const quantity = Number(value)

  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new SaleValidationError(`${label}: expected positive integer`)

  return quantity
}

export const monetaryFields = ['totalProductsPrice', 'discountAmount', 'netTotal', 'valueDelivery', 'tip', 'change'] as const
export type MonetaryHeader = Record<(typeof monetaryFields)[number], unknown>

/**
 * H7: el total que envió el POS no cuadra con el que recalcula el back (precios, impuestos o domicilio
 * cambiaron desde que el POS cargó el catálogo). Se lanza antes del commit: rechazo definitivo y reintentable.
 */
export class PricingMismatchError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'PricingMismatchError'
  }
}

/** Como assertSameMoney, para montos que afirma el cliente: lanza PricingMismatchError. */
export function assertClientMoney(expected: unknown, actual: unknown, label: string): void {
  if (cents(expected, label) !== cents(actual, label)) throw new PricingMismatchError(`${label}: monetary mismatch (expected ${expected}, received ${actual})`)
}

export function assertSameMoney(expected: unknown, actual: unknown, label: string): void {
  if (cents(expected, label) !== cents(actual, label)) throw new Error(`${label}: monetary mismatch (expected ${expected}, received ${actual})`)
}

export function assertSaleHeader(expected: MonetaryHeader, actual: unknown): void {
  if (!actual || typeof actual !== 'object') throw new Error('Missing sale header')
  const row = actual as Record<string, unknown>

  for (const field of monetaryFields) assertSameMoney(expected[field], row[field], field)
}

export function assertDiscountHeader(expected: Discount | null, actual: unknown): void {
  if (!actual || typeof actual !== 'object') throw new Error('Missing discount header')
  const row = actual as Record<string, unknown>

  if ((row.discountType ?? null) !== (expected?.type ?? null)) throw new Error('discountType: mismatch')
  if (expected) assertSameMoney(expected.value, row.discountValue, 'discountValue')
  else if (row.discountValue != null) throw new Error('discountValue: expected null')
}

/** TAX-2.3: the stored fiscal header must echo the engine's exactly (or be absent on an untaxed sale). */
export function assertTaxHeader(expected: { taxEngineVersion: number; taxIncludedTotal: string; taxAddedTotal: string; taxDeliveryTotal?: string; taxDeliveryCode?: string } | null, actual: unknown): void {
  if (!actual || typeof actual !== 'object') throw new Error('Missing sale header')
  const row = actual as Record<string, unknown>

  if (!expected) {
    if (row.taxEngineVersion != null || row.taxIncludedTotal != null || row.taxAddedTotal != null) throw new Error('taxEngineVersion: expected an untaxed sale')

    return
  }
  if (Number(row.taxEngineVersion) !== expected.taxEngineVersion) throw new Error('taxEngineVersion: mismatch')
  assertSameMoney(expected.taxIncludedTotal, row.taxIncludedTotal, 'taxIncludedTotal')
  assertSameMoney(expected.taxAddedTotal, row.taxAddedTotal, 'taxAddedTotal')
  // H5: impuesto del domicilio propio; ausente = sin impuesto en el domicilio.
  if (expected.taxDeliveryTotal == null) {
    if (row.taxDeliveryTotal != null || row.taxDeliveryCode != null) throw new Error('taxDeliveryTotal: expected no delivery tax')

    return
  }
  assertSameMoney(expected.taxDeliveryTotal, row.taxDeliveryTotal, 'taxDeliveryTotal')
  if (row.taxDeliveryCode !== expected.taxDeliveryCode) throw new Error('taxDeliveryCode: mismatch')
}
