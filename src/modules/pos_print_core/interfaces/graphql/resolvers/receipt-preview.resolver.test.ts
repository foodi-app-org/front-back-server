/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

import { DEFAULT_RECEIPT_SETTINGS } from '../../../domain/receipt-settings'
import { loadReceiptSettings } from '../../../infrastructure/receipt-settings.reader'
import { previewReceiptTicket, printReceiptSample } from './receipt-preview.resolver'

jest.mock('@modules/store/main/factories/store-services.factory', () => ({
  StoreServicesTenantFactory: () => ({ findById: { execute: jest.fn().mockResolvedValue({ storeName: 'Comercio de prueba' }) } })
}))
jest.mock('../../../infrastructure/receipt-settings.reader', () => ({
  loadReceiptSettings: jest.fn(),
  loadLogoBase64: jest.fn().mockResolvedValue(null)
}))
const printSample = jest.fn()

jest.mock('../../../infrastructure/adapters/escpos-usb-printer.adapter', () => ({
  EscposNetworkPrinterAdapter: jest.fn().mockImplementation(() => ({ print: printSample })),
  columnsFor: jest.fn().mockImplementation((printer: string, width: number) => Promise.resolve(printer === 'Caja' ? 42 : width))
}))

describe('vista previa de la plantilla', () => {
  const context = { restaurant: 'store-1' } as GraphQLContext

  beforeEach(() => jest.mocked(loadReceiptSettings).mockResolvedValue({
    ...DEFAULT_RECEIPT_SETTINGS, paperSize: '58', numberFormat: 'en-US', dateFormat: 'YYYY-MM-DD'
  }))

  it('aplica el ancho físico y el borrador sin cambiar la plantilla guardada', async () => {
    const preview = await previewReceiptTicket(null, { printer: 'Caja', draft: {
      receiptShowClient: false, receiptShowQr: false, receiptShowUnitPrice: false,
      receiptDensity: 'compact', receiptDivider: 'dot', receiptFooter: 'Hasta pronto'
    } }, context)

    expect(preview.width).toBe(42)
    expect(preview.settings).toMatchObject({ receiptPaperSize: '58', receiptShowQr: true })
    expect(preview.lines.some(line => line.kind === 'qr')).toBe(false)
    const lines = preview.lines.flatMap(line => line.text === undefined ? [] : [line.text])

    expect(lines.every(line => line.length <= 42)).toBe(true)
    const text = lines.join('\n')

    expect(text).toMatch(/Fecha:\s+2026-12-01 14:35/)
    expect(text).toMatch(/Hamburguesa.*\$39,300\.00$/m)
    expect(text).toMatch(/TOTAL\s+\$51,000/)
    expect(text).toContain('.'.repeat(42))
    expect(text).toContain('Hasta pronto')
    expect(text).not.toMatch(/Cliente de ejemplo|c\/u/)
    expect(text).toContain('Comprobante interno')
  })

  it('carga el papel y el contenido guardados sin hardware y rechaza un borrador inválido', async () => {
    const preview = await previewReceiptTicket(null, {}, context)

    expect(preview.width).toBe(32)
    expect(preview.lines).toContainEqual(expect.objectContaining({ kind: 'qr', image: expect.any(String) }))
    await expect(previewReceiptTicket(null, { draft: { receiptCopies: 10 } }, context)).rejects.toThrow('receiptCopies')
  })

  it('envía una copia de la plantilla guardada a la impresora elegida', async () => {
    jest.mocked(loadReceiptSettings).mockResolvedValueOnce({
      ...DEFAULT_RECEIPT_SETTINGS, copies: 5, footer: 'Pie guardado', showQr: false
    })
    printSample.mockResolvedValueOnce(true)
    await expect(printReceiptSample(null, { printer: 'Caja' }, context)).resolves.toMatchObject({ success: true })
    expect(printSample).toHaveBeenCalledWith(
      expect.objectContaining({ info: { title: 'COMPROBANTE DE MUESTRA', pCodeRef: 'MUESTRA-001' } }),
      expect.objectContaining({ printer: 'Caja', copies: 1, footer: 'Pie guardado', showQr: false })
    )
  })

})
