/** @jest-environment node */
import {
  DEFAULT_RECEIPT_SETTINGS,
  normalizeReceiptSettings,
  receiptLineWidth,
  wrapReceiptText
} from '../domain/receipt-settings'

describe('receipt settings', () => {
  it('usa los valores guardados y cae a los predeterminados si son inválidos', () => {
    expect(normalizeReceiptSettings([])).toEqual(DEFAULT_RECEIPT_SETTINGS)
    expect(normalizeReceiptSettings([
      { key: 'receiptPaperSize', value: '58' },
      { key: 'receiptShowLogo', value: false },
      { key: 'receiptCopies', value: 9 },
      { key: 'receiptHeader', value: 'NIT 900.123\r\nCalle 1' },
      { key: 'receiptFooter', value: '  Vuelve pronto  ' },
      { key: 'numberFormat', value: 'en-US' },
      { key: 'dateFormat', value: 'YYYY-MM-DD' },
      { key: 'timezone', value: 'Europe/Madrid' }
    ])).toEqual({ ...DEFAULT_RECEIPT_SETTINGS, paperSize: '58', showLogo: false, copies: 5, header: 'NIT 900.123\nCalle 1', footer: 'Vuelve pronto', numberFormat: 'en-US', dateFormat: 'YYYY-MM-DD', timezone: 'Europe/Madrid' })
    expect(normalizeReceiptSettings([
      { key: 'receiptPaperSize', value: 'A3' },
      { key: 'receiptCopies', value: 'dos' },
      { key: 'receiptShowLogo', value: 'yes' }
    ])).toMatchObject({ paperSize: '80', copies: 1, showLogo: true })
  })

  it('ancho de línea por papel', () => {
    expect(receiptLineWidth('58')).toBe(32)
    expect(receiptLineWidth('80')).toBe(48)
    expect(receiptLineWidth('letter')).toBe(48)
  })

  it('ajusta el texto al ancho respetando saltos de línea', () => {
    expect(wrapReceiptText('NIT 900.123.456-7\nCalle 10 # 20-30 Barrio Centro Bogotá', 20))
      .toEqual(['NIT 900.123.456-7', 'Calle 10 # 20-30', 'Barrio Centro Bogotá'])
    expect(wrapReceiptText('x'.repeat(25), 10)).toEqual(['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx'])
    expect(wrapReceiptText('', 10)).toEqual([])
  })
})

describe('moneda del recibo', () => {
  it('siempre COP: una moneda distinta guardada antes no cambia el recibo', () => {
    expect(normalizeReceiptSettings([{ key: 'currency', value: 'USD' }]).currency).toBe('COP')
    expect(normalizeReceiptSettings([{ key: 'currency', value: 'pesos' }]).currency).toBe('COP')
  })
})
