import { MAX_SALE_LINES } from '../../status_order/domain/sale-limits'
/** Deterministic centavo allocation. All monetary values are BIGINT minor units (centésimas COP). */
export type RefundableLine = { lineId: string; soldQuantity: number; grossMinor: bigint }
export type AllocatedLine = RefundableLine & { netMinor: bigint }

export class RefundError extends Error {
  constructor(public readonly code: string, message: string, public readonly details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'RefundError'
  }
}
export function ensure(condition: unknown, code: string, message: string, details?: Readonly<Record<string, unknown>>): asserts condition {
  if (!condition) throw new RefundError(code, message, details)
}
export function qty(value: unknown, label = 'Cantidad'): number {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1000000,
    'REFUND_INVALID_QUANTITY', `${label} debe ser un entero positivo`)

  return value
}

/** Largest-remainder allocation: sum(line.netMinor) == merchandiseNet, with stable ID tie breaking. */
export function allocateMerchandise(lines: readonly RefundableLine[], merchandiseNet: bigint): AllocatedLine[] {
  ensure(lines.length > 0 && lines.length <= MAX_SALE_LINES, 'REFUND_LINES', 'La venta no tiene un detalle válido')
  ensure(merchandiseNet >= 0n, 'REFUND_INVALID_TOTAL', 'Importe original inválido')
  const used = new Set<string>()
  const gross = lines.reduce((total, line) => {
    qty(line.soldQuantity)
    ensure(Boolean(line.lineId) && !used.has(line.lineId) && line.grossMinor >= 0n,
      'REFUND_LINES', 'Detalle vendido inválido o duplicado')
    used.add(line.lineId)

    return total + line.grossMinor
  }, 0n)

  ensure(merchandiseNet <= gross, 'REFUND_FINANCIAL_MISMATCH', 'El neto de mercancía supera el bruto')
  ensure(gross > 0n || merchandiseNet === 0n, 'REFUND_FINANCIAL_MISMATCH', 'Venta sin bruto reconciliable')
  if (gross === 0n) return lines.map(line => ({ ...line, netMinor: 0n }))
  const base = lines.map(line => {
    const numerator = line.grossMinor * merchandiseNet

    return { ...line, netMinor: numerator / gross, remainder: numerator % gross }
  })
  const allocated = base.reduce((sum, line) => sum + line.netMinor, 0n)
  let pennies = merchandiseNet - allocated
  const ranked = [...base].sort((a, b) => a.remainder === b.remainder
    ? a.lineId.localeCompare(b.lineId)
    : a.remainder > b.remainder ? -1 : 1)

  for (const line of ranked) {
    if (pennies === 0n) break
    line.netMinor += 1n
    pennies -= 1n
  }
  ensure(pennies === 0n, 'REFUND_ALLOCATION', 'No se pudo distribuir el neto')

  return base.map(({ remainder: _remainder, ...line }) => line)
}

/** Difference of cumulative floors: partial refunds always add up exactly to a full refund. */
export function refundDelta(lineNet: bigint, soldQuantity: number, previouslyRefunded: number, newQuantity: number): bigint {
  qty(soldQuantity)
  ensure(Number.isSafeInteger(previouslyRefunded) && previouslyRefunded >= 0 &&
    Number.isSafeInteger(newQuantity) && newQuantity > 0 &&
    previouslyRefunded + newQuantity <= soldQuantity,
  'REFUND_QUANTITY_EXCEEDED', 'La devolución excede las unidades vendidas o ya reservadas')
  const n = BigInt(soldQuantity)

  return lineNet * BigInt(previouslyRefunded + newQuantity) / n -
    lineNet * BigInt(previouslyRefunded) / n
}

/**
 * TAX-2.5: impuesto contenido en lo devuelto de una línea, proporcional al snapshot.
 * Impuesto acumulado = ⌊impuestoLínea × devueltoAcumulado / netoLínea⌋, donde devueltoAcumulado es el
 * mismo acumulado de refundDelta; el residuo va a la base. Por eso: base + impuesto = importe devuelto,
 * 0 ≤ impuesto ≤ importe en cada paso, y la devolución total revierte exactamente el impuesto de la línea.
 * RT-03-07: un impuesto fijo por unidad (PER_UNIT) se devuelve por unidad, ⌊impuestoLínea × unidades / vendidas⌋
 * (73 × unidades), no prorrateado por el neto. Sigue ≤ importe: el descuento nunca toca el impuesto fijo incluido.
 */
export function refundTaxDelta(lineNet: bigint, lineTax: bigint, soldQuantity: number, previouslyRefunded: number, newQuantity: number, perUnit = false): bigint {
  ensure(lineTax >= 0n && lineTax <= lineNet, 'REFUND_TAX_SPLIT', 'El impuesto de la línea no cuadra con su neto')
  refundDelta(lineNet, soldQuantity, previouslyRefunded, newQuantity)
  if (lineNet === 0n) return 0n
  const n = BigInt(soldQuantity)
  const cumulative = (units: number): bigint => perUnit ? lineTax * BigInt(units) / n : lineTax * (lineNet * BigInt(units) / n) / lineNet
  const tax = cumulative(previouslyRefunded + newQuantity) - cumulative(previouslyRefunded)

  ensure(tax <= refundDelta(lineNet, soldQuantity, previouslyRefunded, newQuantity), 'REFUND_TAX_SPLIT', 'El impuesto devuelto supera el importe devuelto')

  return tax
}

/** Proportionally restore sold absolute extras; totals telescope exactly over all partial refunds. */
export function extraDelta(soldExtraQuantity: number, soldQuantity: number, previouslyRefunded: number, newQuantity: number): number {
  ensure(Number.isSafeInteger(soldExtraQuantity) && soldExtraQuantity >= 0,
    'REFUND_INVALID_EXTRAS', 'Cantidad de complemento inválida')
  refundDelta(0n, soldQuantity, previouslyRefunded, newQuantity)

  return Number(BigInt(soldExtraQuantity) * BigInt(previouslyRefunded + newQuantity) / BigInt(soldQuantity) -
    BigInt(soldExtraQuantity) * BigInt(previouslyRefunded) / BigInt(soldQuantity))
}

export function asSafeInt(raw: unknown, label: string): number {
  const n = Number(raw)

  ensure(Number.isSafeInteger(n) && n >= 0, 'REFUND_INVALID_QUANTITY', `${label} inválida`)

  return n
}

/**
 * Efectivo a entregar al devolver mercancía de una venta cobrada con redondeo de efectivo.
 * El efectivo devuelto acumulado sigue al múltiplo inferior de la mercancía devuelta acumulada y,
 * al devolver toda la mercancía, suma el efectivo cobrado por ella llevado a denominaciones del turno:
 * nunca se entrega más de lo cobrado. Con redondeo hacia arriba (a favor del comercio) lo cobrado supera al
 * neto: el excedente vuelve al cliente solo al devolver toda la mercancía. Si ese efectivo ya es múltiplo (sin domicilio/propina impares y
 * misma unidad), es exacto y el redondeo de 5395 queda en cero; si no, el residuo (< unidad) queda
 * registrado en 5395. Un paso intermedio puede entregar 0 o hasta una unidad más que su importe.
 * @param input Importes en unidades menores.
 * @returns Efectivo físico de esta devolución, siempre múltiplo de la unidad.
 */
export function roundedCashRefund (input: {
  netMinor: bigint
  physicalNetMinor: bigint
  unitMinor: bigint
  refundedBeforeMinor: bigint
  amountMinor: bigint
}): bigint {
  const { netMinor: net, physicalNetMinor: physical, unitMinor: unit, refundedBeforeMinor: before, amountMinor: amount } = input

  ensure(unit > 0n && physical >= 0n && before >= 0n && amount >= 0n && before + amount <= net,
    'REFUND_AMOUNT', 'Importe de devolución inválido')
  // Tope físico entregable: el efectivo cobrado por la mercancía, en denominaciones del turno
  // (domicilio o propina no múltiplos no pueden dejar la última devolución bloqueada).
  const cap = physical - (physical % unit)
  const target = (returned: bigint): bigint => {
    if (returned >= net) return cap
    const floor = returned - (returned % unit)

    return floor < cap ? floor : cap
  }

  return target(before + amount) - target(before)
}
