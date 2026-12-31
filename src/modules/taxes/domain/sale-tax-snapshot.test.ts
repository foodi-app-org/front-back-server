import {
 hasTaxSnapshot, soldLineTax, taxRowsWithActivity, toEngineTax, toSoldTaxSnapshot, withPersistedLineTax
} from './sale-tax-snapshot'

describe('snapshot fiscal de la venta', () => {
  it('toEngineTax / toSoldTaxSnapshot conservan la regla y los montos del motor', () => {
    const tax = toEngineTax({ code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: true, deductible: false })

    expect(tax).toEqual({ code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: true, deductible: false })
    expect(toSoldTaxSnapshot(tax, { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, base: 127, amount: 73, included: true }))
      .toEqual({ taxCode: 'INC_BOLSA', taxKind: 'PER_UNIT', taxRate: 0, taxIncluded: true, taxBase: 127, taxAmount: 73, taxAmountPerUnit: 73 })
    expect(toEngineTax({ code: 'IVA_19', kind: 'PERCENT', rate: 19, included: false, deductible: true }).amountPerUnit).toBeNull()
  })

  it('soldLineTax lee solo el snapshot (taxKind vacío → null; vat legacy ignorado)', () => {
    expect(soldLineTax({ vat: 19, taxCode: 'IVA_19' })).toBeNull()
    expect(soldLineTax({ taxCode: 'IVA_19', taxKind: 'PERCENT', taxRate: '19.0000', taxIncluded: 1, taxAmountPerUnit: null }))
      .toEqual({ code: 'IVA_19', kind: 'PERCENT', rate: '19.0000', amountPerUnit: null, included: true })
    expect(() => soldLineTax({ taxCode: 'X', taxKind: 'OTHER' })).toThrow('taxKind')
  })

  it('withPersistedLineTax: solo ventas versionadas reciben tax y taxAdded', () => {
    const lines = [{ id: 1, products: { taxCode: 'IVA_19', taxKind: 'PERCENT', taxRate: 19, taxIncluded: false } }]
    const legacy = withPersistedLineTax(lines, { taxEngineVersion: null, taxAddedTotal: '1900' }, l => l.products)

    expect(legacy).toEqual({ lines })
    expect(legacy.lines[0]).not.toHaveProperty('tax')
    const versioned = withPersistedLineTax(lines, { taxEngineVersion: 1, taxAddedTotal: '1900.00' }, l => l.products)

    expect(versioned.taxAdded).toBe('1900.00')
    expect(versioned.lines[0]).toMatchObject({ tax: { code: 'IVA_19', included: false } })
    expect(hasTaxSnapshot({ taxEngineVersion: 0 })).toBe(false)
  })
})

describe('R5.04 taxRowsWithActivity', () => {
  it('eaId solo si todas las líneas de la tarifa comparten actividad; mixta, sin actividad o sin líneas → null', () => {
    const rows = [{ code: 'IVA_19' }, { code: 'INC_8' }, { code: 'IVA_5' }, { code: 'NO_GRAVADO' }]
    const lines = [
      { code: 'IVA_19', eaId: 'ea-4711' }, { code: 'IVA_19', eaId: 'ea-5611' },
      { code: 'INC_8', eaId: 'ea-5611' }, { code: 'INC_8', eaId: 'ea-5611' },
      { code: 'IVA_5', eaId: null }
    ]

    expect(taxRowsWithActivity(rows, lines)).toEqual([
      { code: 'IVA_19', eaId: null }, { code: 'INC_8', eaId: 'ea-5611' }, { code: 'IVA_5', eaId: null }, { code: 'NO_GRAVADO', eaId: null }
    ])
  })
})
