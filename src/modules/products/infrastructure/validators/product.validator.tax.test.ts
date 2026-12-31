import { productSchema } from './product.validator'

describe('productSchema: campos fiscales', () => {
  const base = { pName: 'Café', ProPrice: 5000 }

  it('acepta categorías del catálogo, null u omitido', () => {
    for (const taxCode of ['IVA_19', 'INC_8', 'INC_BOLSA', null, undefined]) {
      expect(productSchema.validate({ ...base, taxCode }).error).toBeUndefined()
    }
  })

  it('rechaza categorías fuera del catálogo', () => {
    expect(productSchema.validate({ ...base, taxCode: 'IVA_16' }).error?.details[0].path).toEqual(['taxCode'])
  })

  it('H8: \'\' o blancos se normalizan a null (heredar), igual que el cliente; omitido sigue omitido', () => {
    for (const taxCode of ['', '   ']) {
      const { error, value } = productSchema.validate({ ...base, taxCode })

      expect(error).toBeUndefined()
      expect(value.taxCode).toBeNull()
    }
    expect(productSchema.validate(base).value).not.toHaveProperty('taxCode')
    expect(productSchema.validate({ ...base, taxCode: ' IVA_16 ' }).error?.details[0].path).toEqual(['taxCode'])
  })

  it('priceIncludesTax: boolean o null', () => {
    expect(productSchema.validate({ ...base, priceIncludesTax: false }).value.priceIncludesTax).toBe(false)
    expect(productSchema.validate({ ...base, priceIncludesTax: null }).error).toBeUndefined()
    expect(productSchema.validate({ ...base, priceIncludesTax: 'quizá' }).error).toBeDefined()
  })
})
