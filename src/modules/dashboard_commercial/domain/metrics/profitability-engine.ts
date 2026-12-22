import { percentOf } from './metric-registry'

/**
 * Motor único de rentabilidad bruta. Lo usan la tabla de rentabilidad del tablero (filas por producto/categoría)
 * y el diagnóstico de un producto: misma utilidad, mismo margen, mismo markup y mismo veredicto.
 * Puro y en centavos exactos (bigint). Nunca inventa datos: sin ingreso o sin costo determinables → UNKNOWN.
 */

export type ProfitVerdict = 'PROFITABLE' | 'LOW_MARGIN' | 'BREAK_EVEN' | 'LOSS' | 'UNKNOWN'

export interface GrossOutcome {
  /** Ingreso sin impuestos de partida (null = desconocido). */
  revenueExTax: bigint | null
  /** Ingreso sin impuestos − costo; null si alguno de los dos es desconocido. */
  profit: bigint | null
  /** Utilidad ÷ ingreso sin impuestos (2 decimales, half-up). */
  marginPct: number | null
  /** Utilidad ÷ costo (2 decimales, half-up). */
  markupPct: number | null
}

/** Utilidad bruta, margen y markup desde ingreso sin impuestos y costo. Es la única fórmula del sistema. */
export function grossOutcome (revenueExTax: bigint | null, cost: bigint | null): GrossOutcome {
  const profit = revenueExTax !== null && cost !== null ? revenueExTax - cost : null

  return {
    revenueExTax,
    profit,
    marginPct: profit !== null && revenueExTax !== null ? percentOf(profit, revenueExTax) : null,
    markupPct: profit !== null && cost !== null ? percentOf(profit, cost) : null
  }
}

/**
 * Veredicto de un resultado. LOW_MARGIN solo existe si el comercio configuró un margen objetivo: sin objetivo,
 * cualquier utilidad positiva es rentable (no se inventa un umbral). Sin ingreso positivo (periodo dominado por
 * devoluciones) una utilidad ≥ 0 no prueba rentabilidad: UNKNOWN; la pérdida sí se informa, salvo que el periodo
 * tampoco tenga unidades netas vendidas (`netUnits` ≤ 0): solo revierte ventas de otro periodo y no hay nada que juzgar.
 */
export function classifyOutcome (outcome: GrossOutcome, targetMarginPct: number | null, netUnits?: number): ProfitVerdict {
  if (outcome.profit === null) return 'UNKNOWN'
  if (netUnits !== undefined && netUnits <= 0 && (outcome.revenueExTax ?? 0n) <= 0n) return 'UNKNOWN'
  if (outcome.profit < 0n) return 'LOSS'
  if (outcome.revenueExTax === null || outcome.revenueExTax <= 0n) return 'UNKNOWN'
  if (outcome.profit === 0n) return 'BREAK_EVEN'
  if (targetMarginPct !== null && outcome.marginPct !== null && outcome.marginPct < targetMarginPct) return 'LOW_MARGIN'

  return 'PROFITABLE'
}

/** Pérdida, punto de equilibrio o margen bajo el objetivo. */
export const isUnprofitable = (verdict: ProfitVerdict): boolean => verdict === 'LOSS' || verdict === 'BREAK_EVEN' || verdict === 'LOW_MARGIN'

const SEVERITY: Record<ProfitVerdict, number> = { UNKNOWN: 0, PROFITABLE: 1, LOW_MARGIN: 2, BREAK_EVEN: 3, LOSS: 4 }

/** El peor de varios veredictos conocidos; UNKNOWN solo si ninguno se pudo calcular. */
export function worstVerdict (verdicts: readonly ProfitVerdict[]): ProfitVerdict {
  return verdicts.reduce<ProfitVerdict>((worst, current) => (SEVERITY[current] > SEVERITY[worst] ? current : worst), 'UNKNOWN')
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Diagnóstico de un producto                                                                                   */
/* ------------------------------------------------------------------------------------------------------------ */

/** De dónde sale el costo unitario vigente, en orden de preferencia. */
export type UnitCostSource = 'AVERAGE' | 'SALES_HISTORY' | 'SUPPLIER_LAST' | 'NONE'

export type ReasonCode =
  | 'SELLING_BELOW_COST'
  | 'ZERO_MARGIN'
  | 'MARGIN_BELOW_TARGET'
  | 'HISTORY_LOSS'
  | 'HISTORY_BELOW_TARGET'
  | 'HISTORY_ZERO_MARGIN'
  | 'REALIZED_MARGIN_LOWER'
  | 'SUPPLIER_COST_UP'
  | 'COST_PROVISIONAL'
  | 'COST_UNKNOWN'
  | 'PRICE_MISSING'
  | 'TAX_UNDETERMINED'
  | 'HISTORY_TAXED_UNAVAILABLE'
  | 'HISTORY_COST_INCOMPLETE'
  | 'NO_SALES_IN_PERIOD'
  | 'EXTRAS_COST_UNATTRIBUTED'
  | 'COST_ESTIMATED'
  | 'STOCK_NOT_TRACKED'

export type RecommendationCode =
  | 'RAISE_PRICE'
  | 'NEGOTIATE_COST'
  | 'REVIEW_DISCOUNTS'
  | 'REVIEW_SUPPLIER'
  | 'REGISTER_COST'
  | 'INVOICE_RECEIPT'
  | 'SET_PRICE'
  | 'REVIEW_TAX'
  | 'SET_TARGET_MARGIN'

export type Severity = 'CRITICAL' | 'WARNING' | 'INFO'

export interface ProfitReason {
  code: ReasonCode
  severity: Severity
  /** Importe asociado (pérdida por unidad, pérdida del periodo, diferencia de costo…), en centavos. */
  amountMinor: bigint | null
  /** Porcentaje asociado (margen actual, margen realizado…). */
  percent: number | null
  /** Unidades asociadas (vendidas, sin costo…). */
  units: number | null
}

export interface ProfitRecommendation {
  code: RecommendationCode
  /** Precio de venta (con impuesto si el producto lo incluye) sugerido, en centavos. */
  priceMinor: bigint | null
  /** Costo unitario máximo para lograr el objetivo, en centavos. */
  costMinor: bigint | null
}

/** Cómo convertir precio ↔ base sin impuesto con el mismo motor de cobro (inyectado por la infraestructura). */
export interface PricingRule {
  /** Base sin impuesto de un precio; null si el motor no la admite (p. ej. impuesto fijo mayor que el precio). */
  baseOf: (priceMinor: bigint) => bigint | null
  /** Estimación inicial del precio que produce una base (se ajusta con `baseOf`). */
  guessPrice: (baseMinor: bigint) => bigint
}

export interface HistoryFacts {
  /** Fila del producto calculada por `calculateRows` (la misma de la tabla del tablero); null = sin movimientos. */
  units: number
  revenueExTax: bigint | null
  cost: bigint | null
  unknownCostUnits: number
  /** Unidades vendidas brutas (sin restar devoluciones) y su costo congelado sin complementos; null si alguna no tiene costo. */
  saleUnits: number
  saleCost: bigint | null
  /** El periodo tiene impuestos recaudados: el ingreso por producto no es exacto y se deja null. */
  taxedPeriod: boolean
}

export interface ProductProfitInput {
  /** Precio de venta vigente (con impuesto incluido si así se cobra), en centavos; null o ≤ 0 = sin precio. */
  priceMinor: bigint | null
  /** Base sin impuesto del precio vigente; null si el impuesto no se pudo determinar. */
  baseMinor: bigint | null
  taxDetermined: boolean
  /** Impuesto de una unidad según el motor de cobro (incluido o agregado al cobrar); null = se deriva de precio − base. */
  taxMinor: bigint | null
  /** El producto controla existencias (`manageStock`, null = sí). Sin control solo hay costo de venta si lleva receta (sus insumos). */
  stockManaged: boolean
  pricing: PricingRule | null
  /** Capa de valoración (promedio ponderado móvil). */
  layer: { qtyOnHand: number, valueMinor: bigint | null, provisional: boolean } | null
  /** Último costo unitario pactado con el proveedor preferido (o el más reciente). Referencia, no costo contable. */
  supplierLastCostMinor: bigint | null
  history: HistoryFacts | null
  /** Hay costo de complementos (extras) en el periodo sin producto dueño en el catálogo: podría ser de este. */
  unattributedExtras: boolean
  targetMarginPct: number | null
}

export interface UnitEconomics {
  priceMinor: bigint | null
  baseMinor: bigint | null
  taxMinor: bigint | null
  costMinor: bigint | null
  costSource: UnitCostSource
  outcome: GrossOutcome
  verdict: ProfitVerdict
}

export interface ProductProfitAssessment {
  verdict: ProfitVerdict
  /** Hay datos suficientes y el producto no es rentable (pérdida, punto de equilibrio o margen bajo el objetivo). */
  alert: boolean
  unit: UnitEconomics
  /** Resultado realizado en el periodo (mismos números que la tabla del tablero). */
  history: (GrossOutcome & { units: number, revenueExTax: bigint | null, cost: bigint | null, verdict: ProfitVerdict }) | null
  /** Margen con el último costo del proveedor (costo de reposición) si difiere del vigente. */
  replacement: (GrossOutcome & { costMinor: bigint, verdict: ProfitVerdict }) | null
  targetMarginPct: number | null
  reasons: ProfitReason[]
  recommendations: ProfitRecommendation[]
}

/** Puntos de margen por debajo del margen unitario a partir de los cuales lo realizado se considera erosionado. */
export const REALIZED_MARGIN_GAP_POINTS = 5

const BPS = 10_000n
const ceilDiv = (numerator: bigint, denominator: bigint): bigint => (numerator + denominator - 1n) / denominator
const toBps = (pct: number): bigint => BigInt(Math.round(pct * 100))
const MAX_PRICE_STEPS = 10_000

/** Menor precio cuya base sin impuesto alcanza `requiredBase` según el motor de cobro. */
export function priceForBase (requiredBase: bigint, pricing: PricingRule): bigint | null {
  if (requiredBase <= 0n) return null
  let price = pricing.guessPrice(requiredBase)

  if (price < 1n) price = 1n
  let steps = 0
  const reaches = (candidate: bigint): boolean => { const base = pricing.baseOf(candidate)

 return base !== null && base >= requiredBase }

  while (!reaches(price)) {
    price += 1n
    if (++steps > MAX_PRICE_STEPS) return null
  }
  while (price > 1n && reaches(price - 1n)) {
    price -= 1n
    if (++steps > MAX_PRICE_STEPS) break
  }

  return price
}

/** Base mínima para lograr `targetPct` de margen con `cost`: base ≥ costo ÷ (1 − objetivo). */
export function baseForMargin (cost: bigint, targetPct: number): bigint | null {
  const target = toBps(targetPct)

  if (target >= BPS || cost < 0n) return null

  return target <= 0n ? cost : ceilDiv(cost * BPS, BPS - target)
}

/** Costo unitario máximo que deja `targetPct` de margen sobre `base`. */
export function maxCostForMargin (base: bigint, targetPct: number): bigint | null {
  const target = toBps(targetPct)

  if (target >= BPS || base <= 0n) return null

  return (base * (BPS - target)) / BPS
}

function resolveUnitCost (input: ProductProfitInput): { costMinor: bigint | null, source: UnitCostSource } {
  // Sin control de existencias la capa no es costo vigente. Lo vendido sí lo es cuando está completo: un plato con receta
  // (exige el control apagado) congela el costo de sus insumos; sin receta el costo de la venta es desconocido (null).
  const layer = input.stockManaged ? input.layer : null

  if (layer && layer.valueMinor !== null && layer.qtyOnHand > 0) {
    // Mismo redondeo half-up de `averageCost` de la valoración.
    return { costMinor: (layer.valueMinor * 2n + BigInt(layer.qtyOnHand)) / (BigInt(layer.qtyOnHand) * 2n), source: 'AVERAGE' }
  }
  const history = input.history

  // Platos con receta o productos sin existencias valoradas: costo congelado promedio de lo vendido (bruto: las
  // devoluciones sin reingreso restan unidades pero no costo, y dividir netos inflaría el unitario).
  if (history && history.saleCost !== null && history.saleUnits > 0 && history.saleCost >= 0n) {
    return { costMinor: (history.saleCost * 2n + BigInt(history.saleUnits)) / (BigInt(history.saleUnits) * 2n), source: 'SALES_HISTORY' }
  }
  if (input.supplierLastCostMinor !== null) return { costMinor: input.supplierLastCostMinor, source: 'SUPPLIER_LAST' }

  return { costMinor: null, source: 'NONE' }
}

const reason = (code: ReasonCode, severity: Severity, extra: Partial<Omit<ProfitReason, 'code' | 'severity'>> = {}): ProfitReason =>
  ({ code, severity, amountMinor: null, percent: null, units: null, ...extra })

/**
 * Diagnóstico de rentabilidad de un producto. Combina:
 * - unitario vigente: precio sin impuesto (mismo motor de cobro) − costo unitario vigente;
 * - realizado en el periodo: la fila del producto de la tabla del tablero (descuentos, devoluciones y costo congelado);
 * - reposición: el último costo del proveedor, si sube.
 * El veredicto es el peor de los resultados calculables; las razones explican cada uno y las recomendaciones
 * traen precio sugerido o costo máximo calculados con el mismo motor.
 */
export function assessProductProfitability (input: ProductProfitInput): ProductProfitAssessment {
  const reasons: ProfitReason[] = []
  const recommendations: ProfitRecommendation[] = []
  const target = input.targetMarginPct
  const hasPrice = input.priceMinor !== null && input.priceMinor > 0n
  const base = hasPrice && input.taxDetermined ? input.baseMinor : null
  const { costMinor, source } = resolveUnitCost(input)
  const unitOutcome = grossOutcome(base, costMinor)
  const unitVerdict = classifyOutcome(unitOutcome, target)
  const unit: UnitEconomics = {
    priceMinor: hasPrice ? input.priceMinor : null,
    baseMinor: base,
    taxMinor: base !== null && input.priceMinor !== null ? input.taxMinor ?? input.priceMinor - base : null,
    costMinor,
    costSource: source,
    outcome: unitOutcome,
    verdict: unitVerdict
  }
  const h = input.history
  const historyOutcome = h ? grossOutcome(h.revenueExTax, h.cost) : null
  const history = h && historyOutcome
    ? { ...historyOutcome, units: h.units, revenueExTax: h.revenueExTax, cost: h.cost, verdict: classifyOutcome(historyOutcome, target, h.units) }
    : null
  const supplier = input.supplierLastCostMinor
  const replacementOutcome = supplier !== null && source !== 'SUPPLIER_LAST' && costMinor !== null && supplier > costMinor
    ? grossOutcome(base, supplier)
    : null
  const replacement = replacementOutcome && supplier !== null
    ? { ...replacementOutcome, costMinor: supplier, verdict: classifyOutcome(replacementOutcome, target) }
    : null

  /* ---------------------------------------------- datos faltantes --------------------------------------------- */
  if (!hasPrice) {
    reasons.push(reason('PRICE_MISSING', 'WARNING'))
    recommendations.push({ code: 'SET_PRICE', priceMinor: null, costMinor: null })
  } else if (!input.taxDetermined) {
    reasons.push(reason('TAX_UNDETERMINED', 'WARNING'))
    recommendations.push({ code: 'REVIEW_TAX', priceMinor: null, costMinor: null })
  }
  if (source === 'NONE') {
    reasons.push(reason('COST_UNKNOWN', 'WARNING'))
    recommendations.push({ code: 'REGISTER_COST', priceMinor: null, costMinor: null })
  } else if (source === 'SUPPLIER_LAST' || source === 'SALES_HISTORY') {
    reasons.push(reason('COST_ESTIMATED', 'INFO'))
  }
  if (!input.stockManaged) reasons.push(reason('STOCK_NOT_TRACKED', 'INFO'))
  if (source === 'AVERAGE' && input.layer?.provisional) {
    reasons.push(reason('COST_PROVISIONAL', 'INFO'))
    recommendations.push({ code: 'INVOICE_RECEIPT', priceMinor: null, costMinor: null })
  }

  /* ---------------------------------------------- unitario vigente -------------------------------------------- */
  const pricing = input.pricing
  const priceFor = (requiredBase: bigint | null): bigint | null => (requiredBase !== null && pricing ? priceForBase(requiredBase, pricing) : null)

  if (unitVerdict === 'LOSS' && unitOutcome.profit !== null) {
    reasons.push(reason('SELLING_BELOW_COST', 'CRITICAL', { amountMinor: -unitOutcome.profit, percent: unitOutcome.marginPct }))
  } else if (unitVerdict === 'BREAK_EVEN') {
    reasons.push(reason('ZERO_MARGIN', 'CRITICAL', { percent: 0 }))
  } else if (unitVerdict === 'LOW_MARGIN') {
    reasons.push(reason('MARGIN_BELOW_TARGET', 'WARNING', { percent: unitOutcome.marginPct }))
  }
  if ((unitVerdict === 'LOSS' || unitVerdict === 'BREAK_EVEN' || unitVerdict === 'LOW_MARGIN') && costMinor !== null) {
    const requiredBase = target !== null ? baseForMargin(costMinor, target) : costMinor + 1n

    recommendations.push({ code: 'RAISE_PRICE', priceMinor: priceFor(requiredBase), costMinor: null })
    const maxCost = base !== null && target !== null ? maxCostForMargin(base, target) : base !== null ? base - 1n : null

    recommendations.push({ code: 'NEGOTIATE_COST', priceMinor: null, costMinor: maxCost !== null && maxCost >= 0n ? maxCost : null })
  }

  /* ------------------------------------------------- reposición ----------------------------------------------- */
  if (replacement && supplier !== null && costMinor !== null && SEVERITY[replacement.verdict] > SEVERITY[unitVerdict]) {
    reasons.push(reason('SUPPLIER_COST_UP', replacement.verdict === 'LOSS' ? 'CRITICAL' : 'WARNING', {
      amountMinor: supplier - costMinor, percent: replacement.marginPct
    }))
    const requiredBase = target !== null ? baseForMargin(supplier, target) : supplier + 1n

    recommendations.push({ code: 'REVIEW_SUPPLIER', priceMinor: priceFor(requiredBase), costMinor: null })
  }

  /* --------------------------------------------------- realizado ---------------------------------------------- */
  if (!h || h.units <= 0) {
    reasons.push(reason('NO_SALES_IN_PERIOD', 'INFO'))
  } else if (history) {
    if (h.revenueExTax === null && h.taxedPeriod) reasons.push(reason('HISTORY_TAXED_UNAVAILABLE', 'INFO'))
    if (h.cost === null) reasons.push(reason('HISTORY_COST_INCOMPLETE', 'INFO', { units: h.unknownCostUnits }))
    if (history.verdict === 'LOSS' && history.profit !== null) {
      reasons.push(reason('HISTORY_LOSS', 'CRITICAL', { amountMinor: -history.profit, percent: history.marginPct, units: h.units }))
    } else if (history.verdict === 'BREAK_EVEN') {
      reasons.push(reason('HISTORY_ZERO_MARGIN', 'WARNING', { percent: 0, units: h.units }))
    } else if (history.verdict === 'LOW_MARGIN') {
      reasons.push(reason('HISTORY_BELOW_TARGET', 'WARNING', { percent: history.marginPct, units: h.units }))
    }
    const gap = history.marginPct !== null && unitOutcome.marginPct !== null ? unitOutcome.marginPct - history.marginPct : null

    if (gap !== null && gap >= REALIZED_MARGIN_GAP_POINTS) {
      reasons.push(reason('REALIZED_MARGIN_LOWER', 'WARNING', { percent: history.marginPct }))
      recommendations.push({ code: 'REVIEW_DISCOUNTS', priceMinor: null, costMinor: null })
    } else if (history.verdict === 'LOSS' && unitVerdict !== 'LOSS') {
      recommendations.push({ code: 'REVIEW_DISCOUNTS', priceMinor: null, costMinor: null })
    }
  }
  if (input.unattributedExtras) reasons.push(reason('EXTRAS_COST_UNATTRIBUTED', 'INFO'))
  if (target === null) recommendations.push({ code: 'SET_TARGET_MARGIN', priceMinor: null, costMinor: null })

  // El costo de reposición es un riesgo a futuro: alerta, pero no cambia el veredicto de lo que pasa hoy.
  const verdict = worstVerdict([unitVerdict, history?.verdict ?? 'UNKNOWN'])
  const order: Record<Severity, number> = { CRITICAL: 0, WARNING: 1, INFO: 2 }

  return {
    verdict,
    alert: isUnprofitable(verdict) || (replacement !== null && isUnprofitable(replacement.verdict)),
    unit,
    history,
    replacement,
    targetMarginPct: target,
    reasons: reasons.sort((a, b) => order[a.severity] - order[b.severity]),
    recommendations: recommendations.filter((item, index, all) => all.findIndex(other => other.code === item.code) === index)
  }
}
