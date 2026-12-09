/** @jest-environment node */
const print = jest.fn()
jest.mock('@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter', () => ({
  EscposNetworkPrinterAdapter: jest.fn().mockImplementation(() => ({ print }))
}))
jest.mock('@modules/pos_print_core/infrastructure/receipt-settings.reader', () => ({
  loadReceiptSettings: jest.fn().mockResolvedValue({ paperSize: '58', header: 'H', footer: 'F', showLogo: false, copies: 2, currency: 'COP', numberFormat: 'en-US', dateFormat: 'YYYY-MM-DD', timezone: 'America/Bogota' }),
  loadLogoBase64: jest.fn()
}))
const execute = (value: unknown) => ({ execute: jest.fn().mockResolvedValue(value) })
jest.mock('@modules/status_order/infrastructure/services', () => ({
  StatusOrderServicesTenantFactory: () => ({ getOneByCodeRef: execute({ success: true, data: { id: 'c1', createdAt: new Date('2026-01-01T00:00:00Z'), shoppingCartRefCode: 'R1' } }) })
}))
jest.mock('@modules/shopping/main/factories/shopping.factories', () => ({ ShoppingCartServicesTenantFactory: () => ({ getAllByRefCode: execute([]) }) }))
jest.mock('@modules/store/main/factories/store-services.factory', () => ({ StoreServicesTenantFactory: () => ({ findById: execute({ storeName: 'S' }) }) }))
jest.mock('@modules/clients/main/factories/roles-services.factory', () => ({ ClientServicesTenantFactory: () => ({ findById: execute({ data: null }) }) }))
jest.mock('fs/promises', () => ({ ...jest.requireActual('fs/promises'), mkdir: jest.fn(), writeFile: jest.fn() }))
jest.mock('@modules/delivery/application/read-sale-delivery-terms', () => ({ readSaleDeliveryTerms: jest.fn().mockResolvedValue({ deliveryTerms: null }) }))

import { loadLogoBase64, loadReceiptSettings } from '@modules/pos_print_core/infrastructure/receipt-settings.reader'
import type { GraphQLContext } from '@shared/types/context'
import { printResolvers } from './pos_print_core.resolver'

describe('printSaleTicket (rol de impresión)', () => {
  it('imprime la venta con el rol receipt', async () => {
    print.mockResolvedValue(true)
    const res = await printResolvers.Mutation.printSaleTicket(null, { saleId: 'V1' }, { restaurant: 'store-1' } as unknown as GraphQLContext)
    expect(res).toMatchObject({ success: true })
    expect(print).toHaveBeenCalledWith(expect.objectContaining({ info: { pCodeRef: 'V1' } }), expect.objectContaining({
      role: 'receipt', width: 32, copies: 2, header: 'H', footer: 'F', logoBase64: null,
      currency: 'COP', numberFormat: 'en-US', dateFormat: 'YYYY-MM-DD', timezone: 'America/Bogota'
    }))
  })

  it('envía el logo del comercio cuando Mostrar logo está activo', async () => {
    const settings = await loadReceiptSettings('store-1')
    jest.mocked(loadReceiptSettings).mockResolvedValueOnce({ ...settings, showLogo: true })
    jest.mocked(loadLogoBase64).mockResolvedValueOnce('logo-base64')
    print.mockResolvedValue(true)

    await printResolvers.Mutation.printSaleTicket(null, { saleId: 'V1' }, { restaurant: 'store-1' } as unknown as GraphQLContext)

    expect(loadLogoBase64).toHaveBeenCalledWith('store-1')
    expect(print).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ logoBase64: 'logo-base64' }))
  })

})
