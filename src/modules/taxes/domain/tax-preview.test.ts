import { ResolvedLineTax } from './resolve-line-tax'
import { computeTaxPreview } from './tax-preview'

const pct = (rate: number, included: boolean): ResolvedLineTax => ({ code: 'IVA_19', kind: 'PERCENT', rate, included, deductible: true })

describe('computeTaxPreview', () => {
  it('incluido: base = round(p·100/(100+t)), impuesto = p − base (total intacto)', () => {
    expect(computeTaxPreview(10000, pct(19, true))).toEqual({ base: 8403.36, tax: 1596.64 })
    expect(computeTaxPreview(10800, pct(8, true))).toEqual({ base: 10000, tax: 800 })
    const r = computeTaxPreview(3333.33, pct(19, true))

    expect(Math.round((r.base + r.tax) * 100)).toBe(333333)
  })

  it('excluido: impuesto = round_half_up(p·t/100), base = p', () => {
    expect(computeTaxPreview(10000, pct(19, false))).toEqual({ base: 10000, tax: 1900 })
    // 0.5 centavo exacto → sube: 12.50 · 5% = 0.625 → 0.63
    expect(computeTaxPreview(12.5, pct(5, false))).toEqual({ base: 12.5, tax: 0.63 })
  })

  it('tasa 0 → sin impuesto', () => {
    expect(computeTaxPreview(5000, pct(0, true))).toEqual({ base: 5000, tax: 0 })
  })

  it('PER_UNIT (bolsa)', () => {
    const bag: ResolvedLineTax = { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: true, deductible: false }

    expect(computeTaxPreview(200, bag)).toEqual({ base: 127, tax: 73 })
    expect(computeTaxPreview(200, { ...bag, included: false })).toEqual({ base: 200, tax: 73 })
  })

  it('precios grandes sin pérdida de precisión', () => {
    expect(computeTaxPreview(999999999999.99, pct(19, true))).toEqual({ base: 840336134453.77, tax: 159663865546.22 })
  })
})

describe('computeTaxPreview delega en el motor', () => {
  it('PER_UNIT incluido mayor que el precio → error (sin base negativa)', () => {
    const bag: ResolvedLineTax = { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 300, included: true, deductible: false }

    expect(() => computeTaxPreview(200, bag)).toThrow()
  })
})
