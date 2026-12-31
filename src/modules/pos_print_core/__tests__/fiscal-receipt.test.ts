/** @jest-environment node */
import type { ReceiptFiscalDocument } from '@modules/electronic_invoicing/application/receipt-document'

import { NON_FISCAL_RECEIPT_LEGEND } from '../domain/receipt-settings'
import { buildWhatsappReceiptText } from '../domain/services/whatsapp-receipt.service'
import { ReceiptPrinter } from '../infrastructure/adapters/helpers/receipt-printer'

const URL_DIAN = 'https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey='
const fiscal: ReceiptFiscalDocument = {
  title: 'Factura electrónica de venta', number: 'SETP1', codeName: 'CUFE', code: 'a'.repeat(96), verificationUrl: `${URL_DIAN}${'a'.repeat(96)}`, notice: 'Documento validado por la DIAN',
  official: true, details: [{ label: 'Adquirente', value: 'Ana Peña' }], adjustments: ['NC1']
}
const ticket = (document: ReceiptFiscalDocument | null, width = 32, totals: unknown = { subtotal: 1, grandTotalAfterGlobalDiscount: 1 }): string[] => {
  const out: string[] = []
  const none = (): void => undefined
  const printer = { feed: none, justify: none, selectPrintMode: none, setEmphasis: none, printBase64Image: none, cut: none, close: none, text: (value: string) => { out.push(value.replace(/\n$/, '')) }, qrCode: (value: string) => { out.push(`[QR:${value}]`) } }

  new ReceiptPrinter(printer as never, { width }).printDocument({ store: { storeName: 'Tienda' }, products: [], totals, info: { pCodeRef: 'V-1' }, fiscal: document })

  return out
}
const plain = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')

describe('tirilla con documento electrónico', () => {
  it.each([32, 48])('%i columnas: código completo sin cortes, un solo QR y sin leyenda no fiscal', width => {
    const lines = ticket(fiscal, width)
    const at = lines.indexOf('CUFE:')

    expect(lines.filter(line => line.startsWith('[QR:'))).toEqual([`[QR:${fiscal.verificationUrl}]`])
    expect(lines.slice(at + 1, at + 1 + 96 / width).join('')).toBe(fiscal.code)
    expect(plain(lines)).toContain('Adquirente: Ana Peña')
    expect(plain(lines)).toContain('Ajustado por: NC1')
    expect(plain(lines)).not.toContain('Comprobante interno')
    expect(lines.filter(line => !line.startsWith('[QR')).every(line => line.length <= width)).toBe(true)
  })

  it('en pruebas conserva la leyenda no fiscal; sin documento queda como antes; la comanda no lo lleva', () => {
    expect(plain(ticket({ ...fiscal, official: false }))).toContain(plain([NON_FISCAL_RECEIPT_LEGEND]))
    expect(ticket(null)).toContain('[QR:V-1]')
    expect(plain(ticket(null))).toContain(plain([NON_FISCAL_RECEIPT_LEGEND]))
    expect(plain(ticket(fiscal, 32, null))).not.toContain('CUFE')
  })
})

describe('rótulo no fiscal del papel (H-03)', () => {
  it.each([32, 48])('%i columnas: completo, una sola vez y sin pasarse del ancho; la comanda no lo lleva', width => {
    const lines = ticket(null, width)

    expect(NON_FISCAL_RECEIPT_LEGEND).toBe('Comprobante interno. No es factura ni documento equivalente.')
    expect(plain(lines).split(NON_FISCAL_RECEIPT_LEGEND)).toHaveLength(2)
    expect(lines.every(line => line.length <= width)).toBe(true)
    expect(plain(ticket(null, width, null))).not.toContain('Comprobante interno')
  })
})

describe('WhatsApp con documento electrónico', () => {
  const text = (document: ReceiptFiscalDocument | null) => buildWhatsappReceiptText({ storeName: 'T', code: 'V-1', lines: [], totals: { subtotal: 1, total: 1 }, fiscal: document })

  it('incluye número, código y enlace de verificación completos', () => {
    expect(text(fiscal)).toContain('*Factura electrónica de venta SETP1*')
    expect(text(fiscal)).toContain(`CUFE: ${fiscal.code}`)
    expect(text(fiscal)).toContain(fiscal.verificationUrl)
    expect(text(fiscal)).not.toContain(NON_FISCAL_RECEIPT_LEGEND)
    expect(text({ ...fiscal, official: false })).toContain(NON_FISCAL_RECEIPT_LEGEND)
    expect(text(null)).toContain(NON_FISCAL_RECEIPT_LEGEND)
  })
})
