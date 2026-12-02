import { colombiaCivilDate, isTaxCode, rateAt, TAX_CATALOG, TAX_CODES } from './tax-catalog'

describe('catálogo fiscal', () => {
  it('cada categoría es coherente (familia, tipo, código DIAN, tasas)', () => {
    expect(TAX_CODES).toEqual(['IVA_19', 'IVA_5', 'IVA_EXENTO', 'IVA_EXCLUIDO', 'INC_8', 'NO_GRAVADO', 'INC_BOLSA'])
    for (const code of TAX_CODES) {
      const c = TAX_CATALOG[code]
      expect(c.code).toBe(code)
      expect(c.rates.length).toBeGreaterThan(0)
      if (c.family === 'NONE') expect(c.dianCode).toBeNull()
      for (const r of c.rates) expect(c.kind === 'PERCENT' ? typeof r.rate : typeof r.amountPerUnit).toBe('number')
    }
    expect(TAX_CATALOG.IVA_19.dianCode).toBe('01')
    expect(TAX_CATALOG.INC_8).toMatchObject({ dianCode: '04', deductible: false })
    expect(TAX_CATALOG.INC_BOLSA).toMatchObject({ dianCode: '22', kind: 'PER_UNIT' })
    expect(TAX_CATALOG.IVA_EXENTO.deductible).toBe(true)
  })

  it('isTaxCode valida contra el catálogo', () => {
    expect(isTaxCode('INC_8')).toBe(true)
    expect(isTaxCode('IVA_16')).toBe(false)
    expect(isTaxCode(null)).toBe(false)
  })

  it('rateAt devuelve la tasa vigente', () => {
    expect(rateAt('IVA_19', new Date('2026-11-30T12:00:00Z'))?.rate).toBe(19)
    expect(rateAt('INC_8', new Date('2026-11-30T12:00:00Z'))?.rate).toBe(8)
    expect(rateAt('INC_BOLSA', new Date('2026-06-01T12:00:00Z'))?.amountPerUnit).toBe(73)
  })

  it('rateAt respeta la vigencia en fecha civil de Colombia (UTC−5)', () => {
    // 2026-01-01 03:00Z = 2025-12-31 22:00 en Bogotá: aún 2025, sin tasa de bolsa cargada.
    expect(colombiaCivilDate(new Date('2026-01-01T03:00:00Z'))).toBe('2025-12-31')
    expect(rateAt('INC_BOLSA', new Date('2026-01-01T03:00:00Z'))).toBeNull()
    expect(rateAt('INC_BOLSA', new Date('2026-01-01T05:00:00Z'))?.amountPerUnit).toBe(73)
    expect(rateAt('IVA_19', new Date('invalid'))).toBeNull()
  })
})
