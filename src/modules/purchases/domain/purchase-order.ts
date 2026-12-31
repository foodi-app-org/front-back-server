import { getTaxCategory, isTaxCode, rateAt, type TaxCode } from '@modules/taxes/domain/tax-catalog'
import { minor, percentMinor } from 'exact-cart-totals'

/**
 * Orden de compra (roadmap 07 §42.3, F3): un compromiso con el proveedor. No mueve inventario, dinero, impuestos
 * ni el diario. Los montos son estimados (precio pactado e impuesto del catálogo a la fecha de emisión): el costo
 * real lo fija la factura del proveedor (F5).
 */
export const PURCHASE_ORDER_STATUSES = ['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const
export type PurchaseOrderStatus = typeof PURCHASE_ORDER_STATUSES[number]

export const INVENTORY_UNIT_TYPES = ['PRODUCT', 'EXTRA'] as const
export type InventoryUnitType = typeof INVENTORY_UNIT_TYPES[number]

export class PurchaseError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'PurchaseError'
  }
}

export const purchaseFail = (code: string, message: string): never => { throw new PurchaseError(code, message) }

/** Transiciones manuales permitidas. Las de recepción (PARTIALLY_RECEIVED/RECEIVED) las hace F4. */
const TRANSITIONS: Readonly<Record<string, readonly PurchaseOrderStatus[]>> = {
  approve: ['DRAFT'],
  cancel: ['DRAFT', 'APPROVED'],
  close: ['PARTIALLY_RECEIVED', 'RECEIVED'],
  edit: ['DRAFT']
}

export function assertTransition (action: keyof typeof TRANSITIONS, status: PurchaseOrderStatus): void {
  if (!TRANSITIONS[action].includes(status)) {
    purchaseFail('PURCHASE_ORDER_INVALID_STATUS', `No se puede ${ACTION_LABEL[action]} una orden en estado ${STATUS_LABEL[status]}`)
  }
}

const ACTION_LABEL: Record<string, string> = { approve: 'aprobar', cancel: 'cancelar', close: 'cerrar', edit: 'editar' }

export const STATUS_LABEL: Readonly<Record<PurchaseOrderStatus, string>> = {
  DRAFT: 'borrador', APPROVED: 'aprobada', PARTIALLY_RECEIVED: 'recibida parcialmente', RECEIVED: 'recibida', CLOSED: 'cerrada', CANCELLED: 'cancelada'
}

export interface PurchaseOrderLineInput {
  unitType: InventoryUnitType
  unitId: string
  qty: number
  /** Precio unitario pactado antes de impuestos, decimal en pesos ("1234.50"). */
  unitPrice: string
  taxCode?: string | null
  description?: string | null
}

export interface PurchaseOrderInput {
  thirdPartyId: string
  /** AAAA-MM-DD */
  expectedDate?: string | null
  notes?: string | null
  lines: PurchaseOrderLineInput[]
}

export interface PricedLine {
  lineNo: number
  unitType: InventoryUnitType
  unitId: string
  qty: number
  unitPriceMinor: bigint
  taxCode: TaxCode | null
  description: string | null
  baseMinor: bigint
  taxMinor: bigint
}

export const MAX_LINES = 200
export const MAX_QTY = 1_000_000

/** Impuesto estimado de una línea con la tarifa del catálogo vigente en `issueDate` (half-up por línea). */
export function estimatedTaxMinor (taxCode: TaxCode | null, baseMinor: bigint, qty: number, issueDate: Date): bigint {
  if (!taxCode) return 0n
  const category = getTaxCategory(taxCode)
  const version = rateAt(taxCode, issueDate)

  if (!version || category.family === 'NONE') return 0n
  if (category.kind === 'PER_UNIT') return minor(version.amountPerUnit ?? 0, 'tax.perUnit') * BigInt(qty)

  return percentMinor(baseMinor, version.rate ?? 0, 'half-up', 'tax')
}

/** Tarifa porcentual como entero escalado a 4 decimales («19» → 190000, «2.5» → 25000). */
const scaledRate = (rate: number | string): bigint => {
  const [whole, fraction = ''] = String(rate).trim().split('.')

  if (!/^\d+$/.test(whole) || !/^\d{0,4}$/.test(fraction)) purchaseFail('PURCHASE_LINE_TAX_INVALID', 'Tarifa de impuesto inválida')

  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'))
}
const divHalfUp = (numerator: bigint, denominator: bigint): bigint => (numerator * 2n + denominator) / (denominator * 2n)

/**
 * Línea de compra cuyo costo unitario YA incluye el impuesto (D-01): devuelve el precio unitario antes de impuesto y
 * el impuesto a declarar, de modo que precio × cantidad + impuesto = lo facturado (costo × cantidad). Usa la misma
 * tarifa vigente que `estimatedTaxMinor`; el residuo de redondeo queda en el impuesto declarado y el registro de la
 * factura lo valida con su tolerancia (`checkInvoicedTax`). Sin impuesto o familia NONE: el costo ya es la base.
 */
export function splitTaxIncluded (taxCode: TaxCode | null, unitGrossMinor: bigint, qty: number, issueDate: Date): { unitPriceMinor: bigint, taxMinor: bigint } {
  if (unitGrossMinor < 0n || !Number.isInteger(qty) || qty < 1) purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'Costo o cantidad inválidos')
  if (!taxCode) return { unitPriceMinor: unitGrossMinor, taxMinor: 0n }
  const category = getTaxCategory(taxCode)
  const version = rateAt(taxCode, issueDate)

  if (!version || category.family === 'NONE') return { unitPriceMinor: unitGrossMinor, taxMinor: 0n }
  const quantity = BigInt(qty)

  if (category.kind === 'PER_UNIT') {
    const perUnit = minor(version.amountPerUnit ?? 0, 'tax.perUnit')

    if (perUnit > unitGrossMinor) purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'El costo con impuesto es menor que el impuesto por unidad')

    return { unitPriceMinor: unitGrossMinor - perUnit, taxMinor: perUnit * quantity }
  }
  const grossMinor = unitGrossMinor * quantity
  const rate = scaledRate(version.rate ?? 0)
  const baseMinor = divHalfUp(grossMinor * 1_000_000n, 1_000_000n + rate)
  const unitPriceMinor = divHalfUp(baseMinor, quantity)

  return { unitPriceMinor, taxMinor: grossMinor - unitPriceMinor * quantity }
}

/** Valida y valora las líneas: enteros positivos, precio con máximo dos decimales, una línea por unidad. */
export function priceLines (lines: readonly PurchaseOrderLineInput[], issueDate: Date): PricedLine[] {
  if (!Array.isArray(lines) || lines.length === 0) purchaseFail('PURCHASE_ORDER_EMPTY', 'Agrega al menos un producto')
  if (lines.length > MAX_LINES) purchaseFail('PURCHASE_ORDER_TOO_LARGE', `Máximo ${MAX_LINES} líneas por orden`)
  const seen = new Set<string>()

  return lines.map((line, index) => {
    if (!INVENTORY_UNIT_TYPES.includes(line.unitType)) purchaseFail('PURCHASE_LINE_UNIT_INVALID', `Línea ${index + 1}: tipo de producto inválido`)
    const key = `${line.unitType}:${line.unitId}`

    if (!line.unitId || seen.has(key)) purchaseFail('PURCHASE_LINE_DUPLICATE', `Línea ${index + 1}: el producto está repetido o vacío`)
    seen.add(key)
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) purchaseFail('PURCHASE_LINE_QTY_INVALID', `Línea ${index + 1}: la cantidad debe ser un entero entre 1 y ${MAX_QTY}`)
    let unitPriceMinor: bigint

    try { unitPriceMinor = minor(String(line.unitPrice ?? '').trim(), 'unitPrice') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${index + 1}: precio inválido (máximo dos decimales)`) }
    if (unitPriceMinor < 0n) purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${index + 1}: el precio no puede ser negativo`)
    const taxCode = line.taxCode ? (isTaxCode(line.taxCode) ? line.taxCode : purchaseFail('PURCHASE_LINE_TAX_INVALID', `Línea ${index + 1}: tributo desconocido`)) : null
    const baseMinor = unitPriceMinor * BigInt(line.qty)
    const description = (line.description ?? '').trim().slice(0, 200) || null

    return { lineNo: index + 1, unitType: line.unitType, unitId: line.unitId, qty: line.qty, unitPriceMinor, taxCode, description, baseMinor, taxMinor: estimatedTaxMinor(taxCode, baseMinor, line.qty, issueDate) }
  })
}

export const sumMinor = (values: readonly bigint[]): bigint => values.reduce((total, value) => total + value, 0n)

/** Estado derivado de lo recibido por línea (F4). Nunca supera lo pedido. */
export function receivingStatus (lines: ReadonlyArray<{ qtyOrdered: number, qtyReceived: number }>): PurchaseOrderStatus {
  const received = lines.reduce((total, line) => total + line.qtyReceived, 0)

  if (received === 0) return 'APPROVED'

  return lines.every(line => line.qtyReceived >= line.qtyOrdered) ? 'RECEIVED' : 'PARTIALLY_RECEIVED'
}
