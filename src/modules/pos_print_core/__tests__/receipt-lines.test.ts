import { receiptCourtesySavings, resolveReceiptLine } from '../domain/services/receipt-lines'

const shop = (products: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ cantProducts: 2, products: { pName: 'Combo', ProPrice: 9999, ...products }, ...extra })

describe('resolveReceiptLine (compartida por ticket y WhatsApp)', () => {
  it('usa el precio vendido del detalle, no el del catálogo', () => {
    const line = resolveReceiptLine(shop({}), { unitPrice: 7000.5, quantity: 2, productGross: 14001 })

    expect(line).toMatchObject({ unitPrice: 7000.5, quantity: 2, gross: 14001, netTotal: null })
  })

  it('venta antigua sin detalle: precio del carrito', () => {
    expect(resolveReceiptLine(shop({}), undefined)).toMatchObject({ unitPrice: 9999, gross: 19998 })
  })

  it('opciones, extras (bruto del detalle o precio × cantidad), nota y % de descuento', () => {
    const line = resolveReceiptLine(
      shop({
        dataOptional: [{ OptionalProName: 'Bebida', ExtProductFoodsSubOptionalAll: [{ OptionalSubProName: 'Cola' }, {}] }],
        dataExtra: [{ extraName: 'Queso', quantity: 2, extraPrice: 1500 }, { extraName: 'Salsa', extraPrice: 0 }]
      }, { comments: '  sin hielo ' }),
      { productGross: 20000, lineSubtotal: 23000, commercialDiscountAmount: 2300, netTotal: 20700, extras: [{ gross: 3000 }] }
    )

    expect(line.options).toEqual([{ name: 'Bebida', choices: ['Cola'] }])
    expect(line.extras).toEqual([{ name: 'Queso', quantity: 2, gross: 3000 }, { name: 'Salsa', quantity: 1, gross: 0 }])
    expect(line.note).toBe('sin hielo')
    expect(line).toMatchObject({ discount: 2300, discountPercent: 10, netTotal: 20700 })
  })

  it('impuesto: solo el cobrado encima; el por unidad de una cortesía lo asume el comercio', () => {
    const tax = { code: 'IVA_19', kind: 'RATE', rate: 19, amount: 1900, included: false }

    expect(resolveReceiptLine(shop({}), { productGross: 10000, tax }).taxes).toEqual([{ label: 'IVA 19%', amount: 1900 }])
    expect(resolveReceiptLine(shop({}), { productGross: 10000, tax: { ...tax, included: true } }).taxes).toEqual([])
    const bag = { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 73, amount: 73, included: false }

    expect(resolveReceiptLine(shop({}), { free: true, productGross: 0, tax: bag }).taxes).toEqual([])
  })

  it('cortesía: valor original para la línea y ahorro de la venta', () => {
    const line = resolveReceiptLine(shop({}), { free: true, productGross: 0, originalProductTotal: 8000 })

    expect(line).toMatchObject({ free: true, gross: 0, courtesyOriginal: 8000 })
    expect(receiptCourtesySavings([{ free: true, courtesyAmount: 8000 }, { free: false, courtesyAmount: 500 }, undefined])).toBe(8000)
  })
})
