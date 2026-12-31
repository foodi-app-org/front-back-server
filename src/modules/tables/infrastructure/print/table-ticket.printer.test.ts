/** @jest-environment node */
const print = jest.fn()

jest.mock('@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter', () => ({
  EscposNetworkPrinterAdapter: jest.fn().mockImplementation(() => ({ print }))
}))
jest.mock('@modules/pos_print_core/infrastructure/receipt-settings.reader', () => ({
  loadReceiptSettings: jest.fn().mockResolvedValue({ paperSize: '80mm', header: 'H', footer: 'F', showLogo: false, copies: 2 }),
  loadLogoBase64: jest.fn()
}))
jest.mock('@modules/store/main/factories/store-services.factory', () => ({
  StoreServicesTenantFactory: () => ({ findById: { execute: jest.fn().mockResolvedValue({ storeName: 'S' }) } })
}))

import { printTableTicket } from './table-ticket.printer'

type Document = Parameters<typeof printTableTicket>[1]
const doc = (totals: unknown): Document => ({ products: [], totals, info: { pCodeRef: 'M1' } }) as unknown as Document

describe('printTableTicket (rol de impresión)', () => {
  beforeEach(() => print.mockReset().mockResolvedValue(true))

  it('comanda de cocina (sin totales) → rol kitchen, una copia', async () => {
    await printTableTicket('store-1', doc(null))
    expect(print).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: 'kitchen', copies: 1 }))
  })

  it('precuenta (con totales) → rol receipt, copias configuradas', async () => {
    await printTableTicket('store-1', doc({ grandTotalAfterGlobalDiscount: 5000 }))
    expect(print).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: 'receipt', copies: 2 }))
  })
})
