import { calculateRows, type DimensionFacts } from './profitability'
import {
  assessProductProfitability, baseForMargin, classifyOutcome, grossOutcome, maxCostForMargin, priceForBase,
  type PricingRule, type ProductProfitInput
} from './profitability-engine'

/** IVA 19 % incluido con el redondeo del motor de cobro: base = round(precio × 100 / 119). */
const iva19: PricingRule = {
  baseOf: price => (price * 100n * 2n + 119n) / (119n * 2n),
  guessPrice: base => (base * 119n) / 100n
}
const noTax: PricingRule = { baseOf: price => price, guessPrice: base => base }
const input = (overrides: Partial<ProductProfitInput> = {}): ProductProfitInput => ({
  priceMinor: 11_900_00n,
  baseMinor: 10_000_00n,
  taxDetermined: true,
  taxMinor: null,
  stockManaged: true,
  pricing: iva19,
  layer: { qtyOnHand: 10, valueMinor: 60_000_00n, provisional: false },
  supplierLastCostMinor: null,
  history: null,
  unattributedExtras: false,
  targetMarginPct: null,
  ...overrides
})
const fact = (overrides: Partial<DimensionFacts>): DimensionFacts => ({
  key: 'p1', saleNetMinor: 0n, saleUnits: 0, refundUnits: 0, refundExTaxMinor: 0n,
  saleCostMinor: 0n, saleUnknownQty: 0, returnCostMinor: 0n, returnUnknownQty: 0, extraSaleCostMinor: 0n, extraSaleUnknownQty: 0, ...overrides
})

describe('profitability-engine', () => {
  it('grossOutcome: utilidad, margen y markup exactos; null si falta un dato', () => {
    expect(grossOutcome(10_000n, 6_000n)).toEqual({ revenueExTax: 10_000n, profit: 4_000n, marginPct: 40, markupPct: 66.67 })
    expect(grossOutcome(null, 6_000n)).toEqual({ revenueExTax: null, profit: null, marginPct: null, markupPct: null })
    expect(grossOutcome(10_000n, null).profit).toBeNull()
  })

  it('classifyOutcome: pérdida, equilibrio, bajo objetivo, rentable y desconocido', () => {
    expect(classifyOutcome(grossOutcome(100n, 120n), null)).toBe('LOSS')
    expect(classifyOutcome(grossOutcome(100n, 100n), null)).toBe('BREAK_EVEN')
    expect(classifyOutcome(grossOutcome(100n, 80n), 30)).toBe('LOW_MARGIN')
    expect(classifyOutcome(grossOutcome(100n, 80n), null)).toBe('PROFITABLE')
    expect(classifyOutcome(grossOutcome(100n, 70n), 30)).toBe('PROFITABLE')
    expect(classifyOutcome(grossOutcome(null, 70n), 30)).toBe('UNKNOWN')
  })

  it('classifyOutcome: sin ingreso positivo una utilidad ≥ 0 es desconocida; la pérdida se mantiene', () => {
    // Periodo dominado por devoluciones: ingreso −4.000, costo −5.000 → utilidad +1.000 no es rentabilidad.
    expect(classifyOutcome(grossOutcome(-4_000n, -5_000n), null)).toBe('UNKNOWN')
    expect(classifyOutcome(grossOutcome(0n, 0n), null)).toBe('UNKNOWN')
    expect(classifyOutcome(grossOutcome(0n, 500n), null)).toBe('LOSS')
    expect(classifyOutcome(grossOutcome(-4_000n, -2_500n), null)).toBe('LOSS')
    const [refunded] = calculateRows([fact({ refundUnits: 2, refundExTaxMinor: 4_000n, returnCostMinor: 5_000n })], 0n, null)

    expect(refunded).toMatchObject({ revenueExTax: -4_000n, cost: -5_000n, profit: 1_000n, verdict: 'UNKNOWN' })
  })

  it('periodo de solo devoluciones: ni pérdida ni alerta; con ventas la pérdida se sigue informando', () => {
    // Devolvió 1 (ingreso −4.000, costo −2.500): la utilidad −1.500 no es una venta con pérdida.
    const [returned] = calculateRows([fact({ refundUnits: 1, refundExTaxMinor: 4_000n, returnCostMinor: 2_500n })], 0n, 30)

    expect(returned).toMatchObject({ units: -1, profit: -1_500n, verdict: 'UNKNOWN', belowCost: false })
    const [given] = calculateRows([fact({ saleUnits: 1, saleCostMinor: 500n })], 0n, 30)

    expect(given).toMatchObject({ units: 1, profit: -500n, verdict: 'LOSS', belowCost: true })
    const assessment = assessProductProfitability(input({
      history: { units: -1, revenueExTax: -4_000n, cost: -2_500n, unknownCostUnits: 0, saleUnits: 0, saleCost: null, taxedPeriod: false }
    }))

    expect(assessment.history?.verdict).toBe('UNKNOWN')
    expect(assessment.reasons.map(item => item.code)).not.toContain('HISTORY_LOSS')
  })

  it('el costo de los complementos cuenta en la utilidad pero no en el costo unitario del producto', () => {
    // Vendido 25.000 (20.000 + complemento 5.000); costo 8.000 + 3.000 → utilidad 14.000, 56 %.
    const [row] = calculateRows([fact({ saleNetMinor: 2_500_000n, saleUnits: 1, saleCostMinor: 1_100_000n, extraSaleCostMinor: 300_000n })], 0n, null)

    expect(row).toMatchObject({ profit: 1_400_000n, marginPct: 56, saleCost: 800_000n })
    // Un complemento sin costo conocido deja la fila sin utilidad, no el costo unitario del producto.
    const [unknown] = calculateRows([fact({ saleNetMinor: 2_500_000n, saleUnits: 1, saleCostMinor: 800_000n, saleUnknownQty: 1, extraSaleUnknownQty: 1 })], 0n, null)

    expect(unknown).toMatchObject({ cost: null, profit: null, saleCost: 800_000n })
  })

  it('calculateRows aplica el margen objetivo: margen 20 % con objetivo 30 % → LOW_MARGIN', () => {
    const [row] = calculateRows([fact({ saleNetMinor: 10_000n, saleUnits: 2, saleCostMinor: 8_000n })], 0n, 30)

    expect(row).toMatchObject({ profit: 2_000n, marginPct: 20, verdict: 'LOW_MARGIN', saleUnits: 2, saleCost: 8_000n })
    expect(calculateRows([fact({ saleNetMinor: 10_000n, saleUnits: 2, saleCostMinor: 8_000n })], 0n, null)[0].verdict).toBe('PROFITABLE')
  })

  it('la tabla del tablero usa el mismo motor: mismos números y veredicto', () => {
    const [row] = calculateRows([fact({ saleNetMinor: 10_000n, saleUnits: 2, saleCostMinor: 12_000n })], 0n, 20)
    const outcome = grossOutcome(10_000n, 12_000n)

    expect(row).toMatchObject({ profit: outcome.profit, marginPct: outcome.marginPct, markupPct: outcome.markupPct, belowCost: true, verdict: 'LOSS' })
    const [taxed] = calculateRows([fact({ saleNetMinor: 10_000n, saleUnits: 2, saleCostMinor: 1_000n })], 500n, 20)

    expect(taxed.verdict).toBe('UNKNOWN')
  })

  it('priceForBase encuentra el menor precio cuya base alcanza la requerida (IVA incluido)', () => {
    const price = priceForBase(10_000_00n, iva19)

    expect(price).not.toBeNull()
    expect(iva19.baseOf(price as bigint)).toBeGreaterThanOrEqual(10_000_00n)
    expect(iva19.baseOf((price as bigint) - 1n)).toBeLessThan(10_000_00n)
    expect(priceForBase(0n, noTax)).toBeNull()
  })

  it('priceForBase desciende hasta el precio mínimo exacto cuando la estimación se pasa', () => {
    const overshoot: PricingRule = { baseOf: price => price, guessPrice: base => base * 2n }

    expect(priceForBase(5_000n, overshoot)).toBe(5_000n)
  })

  it('baseForMargin y maxCostForMargin', () => {
    expect(baseForMargin(7_000n, 30)).toBe(10_000n)
    expect(baseForMargin(7_000n, 100)).toBeNull()
    expect(maxCostForMargin(10_000n, 30)).toBe(7_000n)
  })

  it('producto rentable con promedio ponderado: sin alerta', () => {
    const result = assessProductProfitability(input())

    expect(result.unit.costSource).toBe('AVERAGE')
    expect(result.unit.costMinor).toBe(6_000_00n)
    expect(result.unit.outcome.marginPct).toBe(40)
    expect(result.verdict).toBe('PROFITABLE')
    expect(result.alert).toBe(false)
    expect(result.recommendations.map(item => item.code)).toEqual(['SET_TARGET_MARGIN'])
  })

  it('vende por debajo del costo: alerta crítica y precio sugerido para no perder', () => {
    const result = assessProductProfitability(input({ layer: { qtyOnHand: 2, valueMinor: 24_000_00n, provisional: false } }))

    expect(result.verdict).toBe('LOSS')
    expect(result.alert).toBe(true)
    expect(result.reasons[0]).toMatchObject({ code: 'SELLING_BELOW_COST', severity: 'CRITICAL', amountMinor: 2_000_00n })
    const raise = result.recommendations.find(item => item.code === 'RAISE_PRICE')

    expect(raise?.priceMinor).not.toBeNull()
    expect(iva19.baseOf(raise?.priceMinor as bigint)).toBeGreaterThan(12_000_00n)
    expect(result.recommendations.find(item => item.code === 'NEGOTIATE_COST')?.costMinor).toBe(9_999_99n)
  })

  it('margen bajo el objetivo: precio para el objetivo y costo máximo', () => {
    const result = assessProductProfitability(input({ targetMarginPct: 50 }))

    expect(result.verdict).toBe('LOW_MARGIN')
    expect(result.reasons[0].code).toBe('MARGIN_BELOW_TARGET')
    const raise = result.recommendations.find(item => item.code === 'RAISE_PRICE')

    expect(iva19.baseOf(raise?.priceMinor as bigint)).toBeGreaterThanOrEqual(12_000_00n)
    expect(result.recommendations.find(item => item.code === 'NEGOTIATE_COST')?.costMinor).toBe(5_000_00n)
  })

  it('margen exactamente cero: punto de equilibrio', () => {
    const result = assessProductProfitability(input({ layer: { qtyOnHand: 1, valueMinor: 10_000_00n, provisional: false } }))

    expect(result.verdict).toBe('BREAK_EVEN')
    expect(result.reasons[0].code).toBe('ZERO_MARGIN')
  })

  it('sin costo conocido: desconocido, sin alerta, pide registrar el costo', () => {
    const result = assessProductProfitability(input({ layer: { qtyOnHand: 5, valueMinor: null, provisional: false } }))

    expect(result.verdict).toBe('UNKNOWN')
    expect(result.alert).toBe(false)
    expect(result.reasons.map(item => item.code)).toContain('COST_UNKNOWN')
    expect(result.recommendations.map(item => item.code)).toContain('REGISTER_COST')
  })

  it('receta o sin existencias valoradas: costo promedio de lo vendido', () => {
    const result = assessProductProfitability(input({
      layer: null,
      history: { units: 4, revenueExTax: 40_000_00n, cost: 30_000_00n, unknownCostUnits: 0, saleUnits: 4, saleCost: 30_000_00n, taxedPeriod: false }
    }))

    expect(result.unit.costSource).toBe('SALES_HISTORY')
    expect(result.unit.costMinor).toBe(7_500_00n)
    expect(result.reasons.map(item => item.code)).toContain('COST_ESTIMATED')
  })

  it('costo histórico con devoluciones sin reingreso: unitario = costo bruto ÷ unidades vendidas brutas', () => {
    // 10 vendidas a costo 1.000 en total; 8 reembolsadas sin reingreso (neto 2 unidades, costo neto 1.000).
    const result = assessProductProfitability(input({
      layer: null,
      history: { units: 2, revenueExTax: 2_000n, cost: 1_000n, unknownCostUnits: 0, saleUnits: 10, saleCost: 1_000n, taxedPeriod: false }
    }))

    expect(result.unit.costSource).toBe('SALES_HISTORY')
    expect(result.unit.costMinor).toBe(100n)
  })

  it('producto sin control de existencias: no usa capa ni histórico, cae al proveedor o queda desconocido', () => {
    const history = { units: 4, revenueExTax: 40_000_00n, cost: null, unknownCostUnits: 4, saleUnits: 4, saleCost: null, taxedPeriod: false }
    const unknown = assessProductProfitability(input({ stockManaged: false, history }))

    expect(unknown.unit).toMatchObject({ costSource: 'NONE', costMinor: null, verdict: 'UNKNOWN' })
    expect(unknown.verdict).toBe('UNKNOWN')
    expect(unknown.reasons.map(item => item.code)).toEqual(expect.arrayContaining(['COST_UNKNOWN', 'STOCK_NOT_TRACKED', 'HISTORY_COST_INCOMPLETE']))
    const supplier = assessProductProfitability(input({ stockManaged: false, supplierLastCostMinor: 7_000_00n, history }))

    expect(supplier.unit).toMatchObject({ costSource: 'SUPPLIER_LAST', costMinor: 7_000_00n, verdict: 'PROFITABLE' })
    expect(supplier.reasons.map(item => item.code)).toEqual(expect.arrayContaining(['COST_ESTIMATED', 'STOCK_NOT_TRACKED']))
  })

  it('plato con receta (control apagado): el costo congelado completo de lo vendido es su costo; la capa vieja no', () => {
    const history = { units: 4, revenueExTax: 40_000_00n, cost: 12_000_00n, unknownCostUnits: 0, saleUnits: 4, saleCost: 12_000_00n, taxedPeriod: false }
    const dish = assessProductProfitability(input({ stockManaged: false, layer: { qtyOnHand: 5, valueMinor: 45_000_00n, provisional: false }, supplierLastCostMinor: 7_000_00n, history }))

    expect(dish.unit).toMatchObject({ costSource: 'SALES_HISTORY', costMinor: 3_000_00n })
  })

  it('histórico en equilibrio sin objetivo: HISTORY_ZERO_MARGIN, no HISTORY_BELOW_TARGET', () => {
    const result = assessProductProfitability(input({
      history: { units: 2, revenueExTax: 20_000_00n, cost: 20_000_00n, unknownCostUnits: 0, saleUnits: 2, saleCost: 20_000_00n, taxedPeriod: false }
    }))
    const codes = result.reasons.map(item => item.code)

    expect(result.history?.verdict).toBe('BREAK_EVEN')
    expect(codes).toContain('HISTORY_ZERO_MARGIN')
    expect(codes).not.toContain('HISTORY_BELOW_TARGET')
    const low = assessProductProfitability(input({
      targetMarginPct: 30,
      history: { units: 2, revenueExTax: 20_000_00n, cost: 16_000_00n, unknownCostUnits: 0, saleUnits: 2, saleCost: 16_000_00n, taxedPeriod: false }
    }))

    expect(low.reasons.find(item => item.code === 'HISTORY_BELOW_TARGET')).toMatchObject({ percent: 20 })
  })

  it('impuesto agregado al cobrar: el impuesto unitario viene del motor de cobro', () => {
    const result = assessProductProfitability(input({ priceMinor: 10_000_00n, baseMinor: 10_000_00n, pricing: noTax, taxMinor: 1_900_00n }))

    expect(result.unit).toMatchObject({ priceMinor: 10_000_00n, baseMinor: 10_000_00n, taxMinor: 1_900_00n })
    expect(assessProductProfitability(input()).unit.taxMinor).toBe(1_900_00n)
  })

  it('solo último costo del proveedor: estimado', () => {
    const result = assessProductProfitability(input({ layer: null, supplierLastCostMinor: 11_000_00n }))

    expect(result.unit.costSource).toBe('SUPPLIER_LAST')
    expect(result.verdict).toBe('LOSS')
  })

  it('el proveedor subió el costo: alerta de reposición sin cambiar el veredicto actual', () => {
    const result = assessProductProfitability(input({ supplierLastCostMinor: 10_500_00n }))

    expect(result.verdict).toBe('PROFITABLE')
    expect(result.replacement?.verdict).toBe('LOSS')
    expect(result.alert).toBe(true)
    expect(result.reasons[0]).toMatchObject({ code: 'SUPPLIER_COST_UP', severity: 'CRITICAL', amountMinor: 4_500_00n })
    expect(result.recommendations.map(item => item.code)).toContain('REVIEW_SUPPLIER')
  })

  it('descuentos o devoluciones: lo realizado da pérdida aunque el precio cubra el costo', () => {
    const result = assessProductProfitability(input({
      history: { units: 10, revenueExTax: 55_000_00n, cost: 60_000_00n, unknownCostUnits: 0, saleUnits: 10, saleCost: 60_000_00n, taxedPeriod: false }
    }))

    expect(result.unit.verdict).toBe('PROFITABLE')
    expect(result.history?.verdict).toBe('LOSS')
    expect(result.verdict).toBe('LOSS')
    expect(result.reasons.map(item => item.code)).toEqual(expect.arrayContaining(['HISTORY_LOSS', 'REALIZED_MARGIN_LOWER']))
    expect(result.recommendations.map(item => item.code)).toContain('REVIEW_DISCOUNTS')
  })

  it('periodo con impuestos: el realizado no se estima', () => {
    const result = assessProductProfitability(input({
      history: { units: 3, revenueExTax: null, cost: 18_000_00n, unknownCostUnits: 0, saleUnits: 3, saleCost: 18_000_00n, taxedPeriod: true }
    }))

    expect(result.history?.verdict).toBe('UNKNOWN')
    expect(result.verdict).toBe('PROFITABLE')
    expect(result.reasons.map(item => item.code)).toContain('HISTORY_TAXED_UNAVAILABLE')
  })

  it('sin precio o impuesto indeterminado: desconocido', () => {
    expect(assessProductProfitability(input({ priceMinor: 0n })).reasons.map(item => item.code)).toContain('PRICE_MISSING')
    const tax = assessProductProfitability(input({ taxDetermined: false, pricing: null }))

    expect(tax.verdict).toBe('UNKNOWN')
    expect(tax.recommendations.map(item => item.code)).toContain('REVIEW_TAX')
  })

  it('costo provisional y extras sin atribuir: avisos informativos', () => {
    const result = assessProductProfitability(input({ layer: { qtyOnHand: 10, valueMinor: 60_000_00n, provisional: true }, unattributedExtras: true }))

    expect(result.reasons.map(item => item.code)).toEqual(expect.arrayContaining(['COST_PROVISIONAL', 'EXTRAS_COST_UNATTRIBUTED', 'NO_SALES_IN_PERIOD']))
    expect(result.recommendations.map(item => item.code)).toContain('INVOICE_RECEIPT')
  })
})
