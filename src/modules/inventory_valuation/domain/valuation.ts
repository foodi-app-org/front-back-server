/**
 * Promedio ponderado móvil por unidad de inventario (roadmap 07 §45.1, D-P3 [VALIDAR CONTADOR]). El estado es
 * (cantidad, valor total) en centavos; el costo unitario solo se deriva para mostrarlo, así el redondeo nunca
 * erosiona el valor. `valueMinor = null` = unidades sin costo conocido (inventario anterior a la valoración).
 */
export interface LayerState {
  qtyOnHand: number
  valueMinor: bigint | null
}

export class ValuationError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'ValuationError'
  }
}

/** División entera half-up para operandos no negativos (mismo criterio que `quantize` del motor). */
export function divHalfUp (numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n || numerator < 0n) throw new ValuationError('VALUATION_ARITHMETIC', 'División de valoración inválida')

  return (numerator * 2n + denominator) / (denominator * 2n)
}

/** Entrada de `qty` unidades con costo total `costMinor` (capitalizable, ya neto de impuestos descontables). */
export function receive (state: LayerState, qty: number, costMinor: bigint): LayerState {
  if (!Number.isInteger(qty) || qty <= 0) throw new ValuationError('VALUATION_QTY_INVALID', 'La cantidad debe ser un entero positivo')
  if (costMinor < 0n) throw new ValuationError('VALUATION_COST_INVALID', 'El costo no puede ser negativo')
  if (state.valueMinor === null) {
    throw new ValuationError('VALUATION_OPENING_REQUIRED', 'El producto tiene unidades sin costo: registra primero su inventario inicial valorado')
  }

  return { qtyOnHand: state.qtyOnHand + qty, valueMinor: state.valueMinor + costMinor }
}

/**
 * Salida de `qty` unidades al promedio. Si agota la existencia toma todo el valor (el residuo de redondeo no
 * queda colgado). Sin costo conocido devuelve `cost: null` (nunca se inventa). Stock insuficiente → error
 * (D-P8: no se vende ni se devuelve por debajo de cero bajo valoración).
 */
export function issue (state: LayerState, qty: number): { next: LayerState, costMinor: bigint | null } {
  if (!Number.isInteger(qty) || qty <= 0) throw new ValuationError('VALUATION_QTY_INVALID', 'La cantidad debe ser un entero positivo')
  if (qty > state.qtyOnHand) throw new ValuationError('VALUATION_INSUFFICIENT', 'No hay existencias valoradas suficientes')
  // Agotadas las unidades sin costo no queda nada por valorar: la siguiente compra parte de cero.
  if (state.valueMinor === null) return { next: { qtyOnHand: state.qtyOnHand - qty, valueMinor: qty === state.qtyOnHand ? 0n : null }, costMinor: null }
  const costMinor = qty === state.qtyOnHand ? state.valueMinor : divHalfUp(state.valueMinor * BigInt(qty), BigInt(state.qtyOnHand))

  return { next: { qtyOnHand: state.qtyOnHand - qty, valueMinor: state.valueMinor - costMinor }, costMinor }
}

/** Costo unitario informativo (para el kardex y la UI); nunca se usa para contabilizar. */
export function unitCost (costMinor: bigint, qty: number): bigint {
  return divHalfUp(costMinor, BigInt(qty))
}

export function averageCost (state: LayerState): bigint | null {
  if (state.valueMinor === null || state.qtyOnHand <= 0) return null

  return divHalfUp(state.valueMinor, BigInt(state.qtyOnHand))
}
