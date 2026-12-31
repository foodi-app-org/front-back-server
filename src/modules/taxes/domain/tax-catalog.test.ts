import {
 colombiaCivilDate, isTaxCode, rateAt, TAX_CATALOG, TAX_CODES
} from './tax-catalog'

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

describe('C6 (R4.10): avisos de tarifas por vencer o por renovar', () => {
  const { TAX_CATALOG, rateAt, taxRateAlert, taxRateAlerts } = require('./tax-catalog') as typeof import('./tax-catalog')
  const at = (iso: string) => new Date(iso)

  it('la bolsa de 2026 está certificada hasta el 31 de diciembre y no tiene fin de vigencia', () => {
    expect(TAX_CATALOG.INC_BOLSA.rates).toEqual([{ amountPerUnit: 73, validFrom: '2026-01-01', validTo: null, certifiedThrough: '2026-12-31' }])
  })

  it('lejos del fin de la certificación no hay aviso; a 30 días o menos, RENEWAL_DUE', () => {
    expect(taxRateAlert('INC_BOLSA', at('2026-11-30T15:00:00Z'))).toBeNull()
    // 2026-12-01 + 30 días = 2026-12-31: entra en la ventana.
    expect(taxRateAlert('INC_BOLSA', at('2026-12-01T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', until: '2026-12-31' })
    expect(taxRateAlert('INC_BOLSA', at('2026-12-31T23:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', until: '2026-12-31' })
  })

  it('pasada la certificación: STALE, y la tarifa se sigue aplicando (la venta no se bloquea)', () => {
    // 2027-01-01T05:00Z es el primer instante del 1 de enero en Bogotá.
    expect(taxRateAlert('INC_BOLSA', at('2027-01-01T05:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'STALE', until: '2026-12-31' })
    expect(rateAt('INC_BOLSA', at('2027-01-01T05:00:00Z'))?.amountPerUnit).toBe(73)
    // Un instante antes sigue siendo 31 de diciembre en Bogotá.
    expect(taxRateAlert('INC_BOLSA', at('2027-01-01T04:59:59Z'))?.kind).toBe('RENEWAL_DUE')
  })

  it('las tarifas sin reajuste periódico ni fin de vigencia no avisan', () => {
    for (const code of ['IVA_19', 'IVA_5', 'IVA_EXENTO', 'IVA_EXCLUIDO', 'INC_8', 'NO_GRAVADO'] as const) {
      expect(taxRateAlert(code, at('2026-12-05T15:00:00Z'))).toBeNull()
    }
    expect(taxRateAlerts(at('2026-12-05T15:00:00Z'))).toEqual([{ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', until: '2026-12-31' }])
    expect(taxRateAlerts(at('2026-06-01T15:00:00Z'))).toEqual([])
  })

  it('antes de la primera vigencia no hay tarifa: EXPIRED sin fecha', () => {
    expect(taxRateAlert('INC_BOLSA', at('2025-06-01T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRED', until: null })
  })

  describe('con un catálogo de prueba', () => {
    const original = TAX_CATALOG.INC_BOLSA.rates
    const setRates = (rates: unknown) => { (TAX_CATALOG.INC_BOLSA as { rates: unknown }).rates = rates }

    afterEach(() => { setRates(original) })

    it('con la tarifa del año siguiente ya cargada no hay aviso', () => {
      setRates([
        { amountPerUnit: 73, validFrom: '2026-01-01', validTo: '2026-12-31', certifiedThrough: '2026-12-31' },
        { amountPerUnit: 76, validFrom: '2027-01-01', validTo: null, certifiedThrough: '2027-12-31' }
      ])
      expect(taxRateAlert('INC_BOLSA', at('2026-12-20T15:00:00Z'))).toBeNull()
      expect(rateAt('INC_BOLSA', at('2027-01-02T15:00:00Z'))?.amountPerUnit).toBe(76)
      expect(taxRateAlert('INC_BOLSA', at('2027-01-02T15:00:00Z'))).toBeNull()
    })

    it('vigencia que termina sin sucesora: EXPIRING dentro de la ventana y EXPIRED después', () => {
      setRates([{ amountPerUnit: 73, validFrom: '2026-01-01', validTo: '2026-12-31' }])
      expect(taxRateAlert('INC_BOLSA', at('2026-10-01T15:00:00Z'))).toBeNull()
      expect(taxRateAlert('INC_BOLSA', at('2026-12-10T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRING', until: '2026-12-31' })
      expect(taxRateAlert('INC_BOLSA', at('2027-01-05T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRED', until: '2026-12-31' })
    })

    it('una versión posterior con hueco no es sucesora: avisa EXPIRING y en el hueco EXPIRED', () => {
      setRates([
        { amountPerUnit: 73, validFrom: '2026-01-01', validTo: '2026-12-31' },
        { amountPerUnit: 76, validFrom: '2027-02-01', validTo: null }
      ])
      expect(taxRateAlert('INC_BOLSA', at('2026-12-10T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRING', until: '2026-12-31' })
      expect(rateAt('INC_BOLSA', at('2027-01-15T15:00:00Z'))).toBeNull()
      expect(taxRateAlert('INC_BOLSA', at('2027-01-15T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRED', until: '2026-12-31' })
      // Un día de hueco también cuenta; la que empieza el día siguiente sí continúa.
      setRates([
        { amountPerUnit: 73, validFrom: '2026-01-01', validTo: '2026-12-31' },
        { amountPerUnit: 76, validFrom: '2027-01-02', validTo: null }
      ])
      expect(taxRateAlert('INC_BOLSA', at('2026-12-10T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'EXPIRING', until: '2026-12-31' })
    })

    it('vigente sin fin pero certificada: la sucesora debe empezar a más tardar al día siguiente de la certificación', () => {
      setRates([
        { amountPerUnit: 73, validFrom: '2026-01-01', validTo: null, certifiedThrough: '2026-12-31' },
        { amountPerUnit: 76, validFrom: '2027-03-01', validTo: null, certifiedThrough: '2027-12-31' }
      ])
      expect(taxRateAlert('INC_BOLSA', at('2026-12-10T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', until: '2026-12-31' })
      expect(taxRateAlert('INC_BOLSA', at('2027-01-10T15:00:00Z'))).toEqual({ code: 'INC_BOLSA', kind: 'STALE', until: '2026-12-31' })
      setRates([
        { amountPerUnit: 73, validFrom: '2026-01-01', validTo: null, certifiedThrough: '2026-12-31' },
        { amountPerUnit: 76, validFrom: '2027-01-01', validTo: null, certifiedThrough: '2027-12-31' }
      ])
      expect(taxRateAlert('INC_BOLSA', at('2026-12-10T15:00:00Z'))).toBeNull()
    })
  })
})
