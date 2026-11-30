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
    text: (value: string) => { out.push(value) },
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
})
