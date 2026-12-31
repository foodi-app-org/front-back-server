import {
  describeProductValidationError,
  PRODUCT_MONEY_MAX,
  PRODUCT_NAME_MAX_LENGTH,
  productEditSchema,
  productSchema
} from './product.validator'

const base = { pName: 'Combo', ProPrice: 1000 }
const errorPath = (input: Record<string, unknown>): unknown => productSchema.validate({ ...base, ...input }).error?.details[0].path[0]

describe('productSchema: límites de creación', () => {
  it('acepta precio 0 y el tope exacto', () => {
    expect(productSchema.validate({ ...base, ProPrice: 0 }).error).toBeUndefined()
    expect(productSchema.validate({ ...base, ProPrice: PRODUCT_MONEY_MAX }).error).toBeUndefined()
  })

  it('rechaza montos negativos o por encima del tope', () => {
    expect(errorPath({ ProPrice: -1 })).toBe('ProPrice')
    expect(errorPath({ ProPrice: PRODUCT_MONEY_MAX + 1 })).toBe('ProPrice')
    expect(errorPath({ ProDescuento: -1 })).toBe('ProDescuento')
    expect(errorPath({ ProDescuento: 1e15 })).toBe('ProDescuento')
    expect(errorPath({ ValueDelivery: -1 })).toBe('ValueDelivery')
    expect(errorPath({ ValueDelivery: 1e15 })).toBe('ValueDelivery')
  })

  it('precio anterior y domicilio siguen siendo opcionales', () => {
    expect(productSchema.validate({ ...base, ProDescuento: null, ValueDelivery: '' }).error).toBeUndefined()
    expect(productSchema.validate({ ...base, ProDescuento: '' }).error).toBeUndefined()
  })

  it('limita el nombre a la columna (255) y los códigos a su longitud', () => {
    expect(productSchema.validate({ ...base, pName: 'x'.repeat(PRODUCT_NAME_MAX_LENGTH) }).error).toBeUndefined()
    expect(errorPath({ pName: 'x'.repeat(PRODUCT_NAME_MAX_LENGTH + 1) })).toBe('pName')
    expect(errorPath({ ProBarCode: 'x'.repeat(51) })).toBe('ProBarCode')
    expect(errorPath({ pCode: 'x'.repeat(101) })).toBe('pCode')
  })

  it('inventario: enteros no negativos; máximo opcional o null', () => {
    expect(productSchema.validate({ ...base, stock: 0, minStock: 0, maxStock: null }).error).toBeUndefined()
    expect(errorPath({ stock: -1 })).toBe('stock')
    expect(errorPath({ stock: 1.5 })).toBe('stock')
    expect(errorPath({ minStock: -1 })).toBe('minStock')
    expect(errorPath({ minStock: 1.5 })).toBe('minStock')
    expect(errorPath({ maxStock: -1 })).toBe('maxStock')
  })
})

describe('productEditSchema: edición', () => {
  const validate = (input: Record<string, unknown>) => productEditSchema.validate(input, { noDefaults: true })

  it('no inyecta valores por defecto ni exige campos ausentes', () => {
    const { error, value } = validate({ ProDescription: 'solo descripción' })

    expect(error).toBeUndefined()
    expect(value).toEqual({ ProDescription: 'solo descripción' })
  })

  it('deja pasar campos que no valida (los filtra el caso de uso)', () => {
    expect(validate({ ProWeight: '1', pState: 1, carProId: 'cat' }).error).toBeUndefined()
  })

  it('rechaza los mismos límites que la creación con mensaje en español', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ProPrice: -5 }, 'El precio es menor al mínimo permitido.'],
      [{ ProPrice: 1e15 }, 'El precio supera el máximo permitido.'],
      [{ ProDescuento: -1 }, 'El precio anterior es menor al mínimo permitido.'],
      [{ ValueDelivery: -1 }, 'El domicilio es menor al mínimo permitido.'],
      [{ pName: '   ' }, 'El nombre es obligatorio.'],
      [{ pName: 'x'.repeat(256) }, 'El nombre supera el máximo permitido.'],
      [{ ProBarCode: 'x'.repeat(51) }, 'El código de barras supera el máximo permitido.'],
      [{ minStock: 1.5 }, 'El stock mínimo debe ser un número entero.']
    ]

    for (const [input, message] of cases) {
      const { error } = validate(input)

      expect(error).toBeDefined()
      expect(describeProductValidationError(error!)).toBe(message)
    }
  })

  it('acepta precio 0 y un producto válido', () => {
    expect(validate({ pName: 'Combo', ProPrice: 0, ProDescuento: 0, ValueDelivery: 0 }).error).toBeUndefined()
  })
})
