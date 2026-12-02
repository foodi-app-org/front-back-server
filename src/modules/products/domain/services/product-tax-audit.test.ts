import { diffProductTax } from './product-tax-audit'

describe('diffProductTax (R2.07)', () => {
  it('al crear solo registra la fiscalidad explícita', () => {
    expect(diffProductTax(null, { taxCode: 'INC_8', priceIncludesTax: null })).toEqual([
      { field: 'taxCode', previousValue: null, nextValue: 'INC_8' }
    ])
    expect(diffProductTax(null, { taxCode: '  ' })).toEqual([])
  })
  it('ignora campos ausentes y valores iguales', () => {
    expect(diffProductTax({ taxCode: 'IVA_19', priceIncludesTax: false }, { taxCode: 'IVA_19' })).toEqual([])
    expect(diffProductTax({ priceIncludesTax: true }, { priceIncludesTax: false })).toEqual([
      { field: 'priceIncludesTax', previousValue: 'true', nextValue: 'false' }
    ])
  })
})
