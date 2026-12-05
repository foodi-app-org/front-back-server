/** @jest-environment node */
import { ReceiptPrinter } from '../infrastructure/adapters/helpers/receipt-printer'

/** Minimal ESC/POS double: records printed text and commands. */
const fakePrinter = () => {
  const out: string[] = []
  const printer = {
    out,
    feed: () => undefined,
    justify: () => undefined,
    selectPrintMode: () => undefined,
    setEmphasis: () => undefined,
    text: (value: string) => { out.push(value.replace(/\n$/, '')) },
    qrCode: (value: string) => { out.push(`[QR:${value}]`) },
    printBase64Image: () => { out.push('[LOGO]') },
    cut: () => undefined,
    close: () => undefined
  }
  return printer
}

const sale = {
  store: { storeName: 'Remo comidas', NitStore: '900.123' },
  products: [{
    cantProducts: 2,
    comments: '',
    products: { pName: 'Hamburguesa doble con queso y tocineta', ProPrice: 10000, dataExtra: [], dataOptional: [] }
  }],
  info: { pCodeRef: 'ABC123' }
}

describe('ReceiptPrinter con ajustes del recibo', () => {
  it('80 mm: líneas de 48, encabezado, pie configurado y QR de la venta', () => {
    const printer = fakePrinter()
    const receipt = new ReceiptPrinter(printer as never, {
      width: 48, header: 'Régimen simplificado\nCalle 10 # 20-30', footer: 'Vuelve pronto', logoBase64: 'aGVsbG8='
    })
    receipt.printHeader(sale)
    receipt.printProducts(sale.products)
    receipt.printFooter(sale.info.pCodeRef)

    expect(printer.out[0]).toBe('[LOGO]')
    expect(printer.out).toContain('Régimen simplificado')
    expect(printer.out).toContain('Calle 10 # 20-30')
    expect(printer.out).toContain('-'.repeat(48))
    expect(printer.out).toContain('[QR:ABC123]')
    expect(printer.out[printer.out.length - 1]).toBe('Vuelve pronto')
    expect(printer.out.join('\n')).not.toContain('¡Gracias por su compra!')
    expect(Math.max(...printer.out.map(line => line.length))).toBeLessThanOrEqual(48)
  })

  it('58 mm: líneas de 32, sin logo ni QR si no hay datos', () => {
    const printer = fakePrinter()
    const receipt = new ReceiptPrinter(printer as never, { width: 32, footer: '' })
    receipt.printHeader(sale)
    receipt.printProducts(sale.products)
    receipt.printFooter(null)

    expect(printer.out).not.toContain('[LOGO]')
    expect(printer.out.some(line => line.startsWith('[QR'))).toBe(false)
    expect(printer.out).toContain('-'.repeat(32))
    expect(Math.max(...printer.out.map(line => line.length))).toBeLessThanOrEqual(32)
  })

  it('R2.09 (UX-9): el ticket se rotula no fiscal y "factura" solo aparece dentro de la aclaración', () => {
    const printer = fakePrinter()
    const receipt = new ReceiptPrinter(printer as never, { width: 48 })
    receipt.printDocument({ ...sale, date: '2026-12-31 23:30' })
    expect(printer.out.findIndex(line => line.startsWith('Documento no fiscal')))
      .toBeGreaterThan(printer.out.findIndex(line => line.startsWith('TOTAL')))
    const ticket = printer.out.join(' ').replace(/\s+/g, ' ')
    expect(ticket).toContain('Documento no fiscal — no reemplaza la factura electrónica / documento equivalente POS')
    expect(ticket.replace('no reemplaza la factura electrónica', '')).not.toMatch(/factura/i)
  })
})


describe('Ticket profesional: venta completa', () => {
  const full = {
    date: '01/12/2026 10:45',
    store: { storeName: 'Remo Comidas Rápidas', NitStore: '900.123' },
    client: { clientName: 'José', clientLastName: 'Ñúñez', ccClient: '1036' },
    info: { pCodeRef: 'T-1' },
    products: [
      { cantProducts: 2, comments: 'Sin cebolla', products: { pName: 'Hamburguesa doble con queso, tocineta y cebolla caramelizada', ProPrice: 28000, dataExtra: [{ extraName: 'Papas', extraPrice: 6000, quantity: 1 }, { extraName: 'Salsa de ajo', extraPrice: 1000, quantity: 2 }], dataOptional: [{ OptionalProName: 'Término', ExtProductFoodsSubOptionalAll: [{ OptionalSubProName: 'Tres cuartos' }] }] } },
      { cantProducts: 1, free: true, products: { pName: 'Limonada de coco', ProPrice: 9000 } },
      { cantProducts: 3, products: { pName: 'Arepa de choclo', ProPrice: 9500 } }
    ],
    totals: {
      subtotal: 98500, globalDiscountPercent: 10, globalDiscountValue: 9850, taxAddedRows: [{ label: 'INC:', amount: 7092 }], delivery: 5000, tip: 8865, grandTotalAfterGlobalDiscount: 109607,
      taxLines: [{ label: 'INC 8%', base: 88650, tax: 7092 }], pricesIncludeTax: false,
      lines: [{ unitPrice: 28000, quantity: 2, productGross: 56000, extras: [{ gross: 6000 }, { gross: 2000 }] }, { unitPrice: 9000, quantity: 1, free: true, productGross: 0, courtesyAmount: 9000 }, { unitPrice: 9500, quantity: 3, productGross: 28500, commercialDiscountAmount: 1500 }],
      payments: [{ method: 'Efectivo', amount: 100000, tendered: 120000, change: 20000 }, { method: 'Tarjeta débito', amount: 9607, reference: 'AUT-889' }]
    }
  }
  const render = (width: number, sale: any = full, currency?: string) => {
    const printer = fakePrinter()
    const r = new ReceiptPrinter(printer as never, { width, currency })
    r.printHeader(sale); r.printClient(sale); r.printSaleInfo(sale)
    r.printProducts(sale.products, { prices: sale.totals !== null, lines: sale.totals?.lines })
    if (sale.totals) r.printTotals(sale.totals)
    r.printFooter(sale.info.pCodeRef)
    return printer.out
  }

  it.each([32, 48])('%i columnas: nada desborda y los importes nunca se parten', (width) => {
    const out = render(width)
    expect(Math.max(...out.map(l => l.length))).toBeLessThanOrEqual(width)
    const ticket = out.join('\n')
    expect(ticket).toMatch(/^2 x Hamburguesa.*\s\$56\.000,00$/m)
    expect(ticket).toMatch(/^\s+\+ Papas\s+\$6\.000,00$/m)
    expect(ticket).toMatch(/^\s+\+ Salsa de ajo x2\s+\$2\.000,00$/m)
    expect(ticket).toMatch(/^\s+\$9\.500,00 c\/u$/m)
    expect(ticket).toMatch(/^TOTAL\s+\$109\.607$/m)
    // Every amount is whole on one line (no "$20." / "000" splits).
    for (const line of out) expect(line).not.toMatch(/\$\d{1,3}\.$/)
  })

  it('etiquetas de cortesía y descuento, opciones, nota y ahorro exacto', () => {
    const ticket = render(48).join('\n')
    expect(ticket).toMatch(/^1 x Limonada de coco\s+\$0,00$/m)
    expect(ticket).toContain('[CORTESÍA] antes $9.000,00')
    expect(ticket).toMatch(/\[DESCUENTO\]\s+-\$1\.500,00$/m)
    expect(ticket).toContain('• Término:')
    expect(ticket).toContain('- Tres cuartos')
    expect(ticket).toContain('Nota: Sin cebolla')
    expect(ticket).toMatch(/^Descuento comercial \(10%\)\s+-\$9\.850$/m)
    expect(ticket).toMatch(/^INC\s+\$7\.092$/m)
    // 9.850 de descuento de la venta (ya incluye el de cada línea) + 9.000 de cortesía: sin contar dos veces.
    expect(ticket).toContain('¡Ahorraste $18.850!')
  })

  it('pagos reales: método, recibido, cambio y referencia', () => {
    const ticket = render(48).join('\n')
    expect(ticket).toMatch(/^PAGOS$/m)
    expect(ticket).toMatch(/^Efectivo\s+\$100\.000$/m)
    expect(ticket).toMatch(/^\s+Recibido\s+\$120\.000$/m)
    expect(ticket).toMatch(/^\s+Cambio\s+\$20\.000$/m)
    expect(ticket).toMatch(/^Tarjeta débito\s+\$9\.607$/m)
    expect(ticket).toContain('Ref: AUT-889')
    expect(ticket).not.toContain('N/A')
  })

  it('venta antigua sin pagos registrados: solo el cambio de la cabecera', () => {
    const ticket = render(32, { ...full, totals: { ...full.totals, payments: [], change: 5000 } }).join('\n')
    expect(ticket).toMatch(/^Cambio\s+\$5\.000$/m)
    expect(ticket).not.toMatch(/^PAGOS?$/m)
  })

  it('comanda: sin precios ni totales, con opciones y nota', () => {
    const kitchen = { ...full, totals: null, info: { title: 'COMANDA', referenceLabel: 'Pedido N°', pCodeRef: '42' } }
    const ticket = render(32, kitchen).join('\n')
    expect(ticket).not.toContain('$')
    expect(ticket).toContain('COMANDA')
    expect(ticket).toContain('[CORTESÍA]')
    expect(ticket).toContain('- Tres cuartos')
    expect(ticket).not.toContain('Documento no fiscal')
  })

  it.each([32, 42, 48])('configuración regional y alineación en %i columnas', width => {
    const printer = fakePrinter()
    const receipt = new ReceiptPrinter(printer as never, {
      width, currency: 'COP', numberFormat: 'en-US', dateFormat: 'YYYY-MM-DD', timezone: 'America/Bogota'
    })
    receipt.printSaleInfo({ date: new Date('2026-12-02T02:15:00Z'), info: { pCodeRef: 'ABC123' } })
    receipt.printProducts(full.products.slice(0, 2), {
      lines: [{ quantity: 12.5, productGross: 1234.56 }, { quantity: 1, productGross: 1000 }]
    })
    receipt.printTotals({ grandTotalAfterGlobalDiscount: 2234.56 })

    expect(printer.out.join('\n')).toMatch(/^Fecha:\s+2026-12-01 21:15$/m)
    const productRows = printer.out.filter(line => /Hamburguesa|Limonada/.test(line))
    expect(productRows.map(line => line.indexOf(' x '))).toEqual([4, 4])
    expect(productRows[0]).toMatch(/12\.5 x Hamburguesa.*  \$1,234\.56$/)
    expect(productRows[1]).toMatch(/Limonada de(?: coco)? +\$1,000\.00$/)
    expect(productRows.every(line => line.length === width)).toBe(true)
    expect(printer.out.join('\n')).toMatch(/^Artículos\s+13\.5$/m)
    expect(printer.out.join('\n')).toMatch(/^TOTAL\s+\$2,234\.56$/m)
    expect(Math.max(...printer.out.map(line => line.length))).toBeLessThanOrEqual(width)
  })

  it('moneda de la tienda: COP sin centavos salvo que existan; USD con centavos', () => {
    const cop = new ReceiptPrinter(fakePrinter() as never, { currency: 'COP' })
    expect(cop.formatMoney(20000)).toBe('$20.000')
    expect(cop.formatMoney(1900.5)).toBe('$1.900,50')
    expect(new ReceiptPrinter(fakePrinter() as never, { currency: 'USD' }).formatMoney(1234.5)).toBe('$1,234.50')
  })
})
