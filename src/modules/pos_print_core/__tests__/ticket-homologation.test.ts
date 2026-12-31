/** @jest-environment node */
import { computeCartTotals } from 'exact-cart-totals'

import { computeSaleReceiptTotals } from '../application/sale-receipt-totals'
import { type ReceiptLineDetail,ReceiptPrinter } from '../infrastructure/adapters/helpers/receipt-printer'

const fakePrinter = () => {
  const out: string[] = []

  return { out, feed: () => undefined, justify: () => undefined, selectPrintMode: () => undefined, setEmphasis: () => undefined, text: (value: string) => { out.push(value.replace(/\n$/, '')) }, qrCode: () => undefined, printBase64Image: () => undefined }
}
/** Venta con la forma de T-68099307 en el detalle del pedido: descuento global del 5 % sobre dos líneas. */
const carts = [
  { shoppingCartId: 's1', priceProduct: 36000, cantProducts: 5, products: { pName: 'Bandeja 3 carnes', pCode: 'SAB-000001', ProPrice: 36000, dataExtra: [{ exPid: 'e1', extraName: 'Hamburguesa 1', extraPrice: 2000, quantity: 1 }, { exPid: 'e2', extraName: 'Hamburguesa 1', extraPrice: 15000, quantity: 1 }], dataOptional: [{ OptionalProName: 'Salsas', ExtProductFoodsSubOptionalAll: [{ OptionalSubProName: 'Tomate' }, { OptionalSubProName: 'Cebolla' }] }] } },
  { shoppingCartId: 's2', priceProduct: 23.57, cantProducts: 7, products: { pName: 'Producto fe267fac', pCode: 'CODE-fe267f', ProPrice: 23.57, dataExtra: [], dataOptional: [] } }
]
const header = { totalProductsPrice: 197164.99, netTotal: 187306.74, discountType: 'PERCENT', discountValue: 5, discountAmount: 9858.25 }
const ticket = (width = 48, detail: (lines: ReceiptLineDetail[]) => ReceiptLineDetail[] = lines => lines) => {
  const totals = computeSaleReceiptTotals(header, carts as never, null)
  const printer = fakePrinter()
  const receipt = new ReceiptPrinter(printer as never, { width })

  receipt.printProducts(carts, { prices: true, lines: detail(totals.lines) })
  receipt.printTotals({ ...totals, lines: detail(totals.lines) })

  return { totals, out: printer.out, text: printer.out.join('\n') }
}

describe('el ticket térmico refleja lo que muestra el detalle del pedido', () => {
  it('cada línea cierra con el mismo neto que el detalle: bruto, extras, descuento y neto de la línea', () => {
    const { text } = ticket()

    expect(text).toMatch(/^5 x Bandeja 3 carnes\s+\$180\.000,00$/m)
    expect(text).toMatch(/^\s+Ref\. SAB-000001$/m)
    expect(text).toMatch(/^\s+\+ Hamburguesa 1\s+\$2\.000,00$/m)
    expect(text).toMatch(/^\s+\+ Hamburguesa 1\s+\$15\.000,00$/m)
    expect(text).toMatch(/^\s+\[DESCUENTO 5%\]\s+-\$9\.850,00$/m)
    expect(text).toMatch(/^\s+Neto línea\s+\$187\.150,00$/m)
    expect(text).toMatch(/^\s+\[DESCUENTO 5%\]\s+-\$8,25$/m)
    expect(text).toMatch(/^\s+Neto línea\s+\$156,74$/m)
    // La línea cuenta de arriba abajo: opciones, complementos y luego el cierre.
    expect(text.indexOf('• Salsas:')).toBeLessThan(text.indexOf('+ Hamburguesa 1'))
    expect(text.indexOf('+ Hamburguesa 1')).toBeLessThan(text.indexOf('[DESCUENTO 5%]'))
  })

  it('los totales usan los mismos nombres y cifras que el resumen de pago', () => {
    const { text } = ticket()

    expect(text).toMatch(/^Subtotal cobrable\s+\$197\.164,99$/m)
    expect(text).toMatch(/^Descuento comercial \(5%\)\s+-\$9\.858,25$/m)
    expect(text).toMatch(/^Neto de mercancía\s+\$187\.306,74$/m)
    expect(text).toMatch(/^TOTAL\s+\$187\.306,74$/m)
  })

  it('el ahorro no cuenta dos veces el descuento que ya está en la venta', () => {
    const { totals, text } = ticket()

    // Σ descuentos de las líneas == descuento de la venta: sumarlos duplicaba el ahorro.
    expect(totals.lines.reduce((sum, line) => sum + (line.commercialDiscountAmount ?? 0), 0)).toBeCloseTo(totals.globalDiscountValue, 2)
    expect(text).toContain('¡Ahorraste $9.858,25!')
    expect(text).not.toContain('19.716,50')
  })

  it.each([32, 48])('en %i columnas nada desborda ni parte un importe', width => {
    const { out } = ticket(width)

    expect(Math.max(...out.map(line => line.length))).toBeLessThanOrEqual(width)
    for (const line of out) expect(line).not.toMatch(/\$\d{1,3}\.$/)
  })

  it('un impuesto cobrado encima de la línea se suma antes del neto; el incluido no se repite', () => {
    const printer = fakePrinter()
    const receipt = new ReceiptPrinter(printer as never, { width: 48 })
    const product = { cantProducts: 1, products: { pName: 'Gaseosa', ProPrice: 10000, dataExtra: [], dataOptional: [] } }

    receipt.printProducts([product], { prices: true, lines: [{ unitPrice: 10000, quantity: 1, productGross: 10000, netTotal: 11900, tax: { code: 'IVA_19', kind: 'PERCENT', rate: 19, amount: 1900, included: false } }] })
    receipt.printProducts([product], { prices: true, lines: [{ unitPrice: 10000, quantity: 1, productGross: 10000, netTotal: 10000, tax: { code: 'IVA_19', kind: 'PERCENT', rate: 19, amount: 1597.48, included: true } }] })
    const text = printer.out.join('\n')

    expect(text).toMatch(/^\s+\+ IVA 19%\s+\$1\.900,00$/m)
    expect(text).toMatch(/^\s+Neto línea\s+\$11\.900,00$/m)
    expect(text.match(/IVA 19%/g)).toHaveLength(1)
    expect(text.match(/Neto línea/g)).toHaveLength(1)
  })

  it('H2: el % de descuento es sobre el bruto de la línea con complementos (propio + global = 19 %)', () => {
    // Bruto 15.000, descuento propio 1.500, global 10 % sobre 13.500 = 1.350 → 2.850 / 15.000 = 19 %.
    // Antes: 2.850 / discountableSubtotal (13.500) = 21,11 %.
    const print = (line: ReceiptLineDetail) => {
      const printer = fakePrinter()

      new ReceiptPrinter(printer as never, { width: 48 }).printProducts([{ cantProducts: 1, products: { pName: 'Plato', ProPrice: 15000, dataExtra: [], dataOptional: [] } }], { prices: true, lines: [line] })

      return printer.out.join('\n')
    }
    const base: ReceiptLineDetail = { unitPrice: 15000, quantity: 1, productGross: 15000, commercialDiscountAmount: 2850, netTotal: 12150 }

    expect(print({ ...base, lineSubtotal: 15000 })).toMatch(/^\s+\[DESCUENTO 19%\]\s+-\$2\.850,00$/m)
    expect(print(base)).toMatch(/^\s+\[DESCUENTO\]\s+-\$2\.850,00$/m)
    expect(print({ ...base, lineSubtotal: 0 })).toMatch(/^\s+\[DESCUENTO\]\s+-\$2\.850,00$/m)
    expect(print({ ...base, lineSubtotal: 2000 })).toMatch(/^\s+\[DESCUENTO 100%\]\s+-\$2\.850,00$/m)
  })

  it('H3: el impuesto propio de un complemento cobrado encima se imprime y la línea cuadra con su neto', () => {
    const cart = [{ shoppingCartId: 'x1', priceProduct: 10000, cantProducts: 1, tax: { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: false },
      products: { pName: 'Combo', ProPrice: 10000, dataOptional: [], dataExtra: [{ exPid: 'b1', extraName: 'Cerveza', extraPrice: 5000, quantity: 1, tax: { code: 'INC_8', kind: 'PERCENT', rate: 8, included: false } }] } }]
    const [line] = computeCartTotals(cart as never, { includeLines: true, globalDiscount: { type: 'PERCENT', value: 10 } }).lines

    expect(line.extras[0].tax).toMatchObject({ amount: 400, included: false })
    const printer = fakePrinter()

    new ReceiptPrinter(printer as never, { width: 48 }).printProducts(cart, { prices: true, lines: [line] })
    const text = printer.out.join('\n')
    // Centavos enteros del texto impreso ("$12.150,00" → 1215000): sin float.
    const money = (label: RegExp) => Number((text.match(label)?.[1] ?? 'NaN').replace(/\D/g, ''))
    const gross = money(/^1 x Combo\s+\$([\d.,]+)$/m)
    const extra = money(/^\s+\+ Cerveza\s+\$([\d.,]+)$/m)
    const discount = money(/^\s+\[DESCUENTO [\d,]+%\]\s+-\$([\d.,]+)$/m)
    const lineTax = money(/^\s+\+ IVA 19%\s+\$([\d.,]+)$/m)
    const extraTax = money(/^\s+\+ INC 8%\s+\$([\d.,]+)$/m)
    const net = money(/^\s+Neto línea\s+\$([\d.,]+)$/m)

    expect(extraTax).toBe(40000)
    expect(gross + extra - discount + lineTax + extraTax).toBe(net)
    expect(text.indexOf('+ INC 8%')).toBeLessThan(text.indexOf('Neto línea'))
  })

  it('la comanda de cocina no recibe precios, referencias ni netos', () => {
    const printer = fakePrinter()

    new ReceiptPrinter(printer as never, { width: 32 }).printProducts(carts, { prices: false })
    const text = printer.out.join('\n')

    expect(text).not.toContain('$')
    expect(text).not.toContain('Ref.')
    expect(text).not.toContain('Neto línea')
  })
})
