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
jest.mock('@modules/electronic_invoicing/main/sale-receipt-document', () => ({ saleReceiptDocument: jest.fn().mockResolvedValue(null) }))

import { saleReceiptDocument } from '@modules/electronic_invoicing/main/sale-receipt-document'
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

  it('prints the electronic document, and still prints when it cannot be read', async () => {
    print.mockResolvedValue(true)
    const run = async () => await printResolvers.Mutation.printSaleTicket(null, { saleId: 'V1' }, { restaurant: 'store-1' } as unknown as GraphQLContext)
    const fiscal = { number: 'SETP1' }

    jest.mocked(saleReceiptDocument).mockResolvedValueOnce(fiscal as never)
    expect(await run()).toMatchObject({ success: true })
    expect(saleReceiptDocument).toHaveBeenLastCalledWith('store-1', 'V1')
    expect(print).toHaveBeenLastCalledWith(expect.objectContaining({ fiscal }), expect.anything())
    jest.mocked(saleReceiptDocument).mockRejectedValueOnce(new Error('database is locked'))
    expect(await run()).toMatchObject({ success: true })
    expect(print).toHaveBeenLastCalledWith(expect.objectContaining({ fiscal: null }), expect.anything())
  })

  it.each([
    ['NO_PRINTER', /No hay una impresora configurada.*Configuración › Impresoras/],
    ['PRINTER_UNAVAILABLE', /no está disponible.*encendida/],
    ['SERVICE_OFF', /servicio de impresión no está activo/],
    ['UNCERTAIN', /no sabemos si el comprobante salió/],
    ['UNKNOWN', /no conocemos la causa/]
  ])('un fallo %s dice qué revisar', async (reason, message) => {
    print.mockImplementationOnce(async (_sale: unknown, options: { onFailure: (failure: string) => void }) => { options.onFailure(reason)

 return false })
    expect(await printResolvers.Mutation.printSaleTicket(null, { saleId: 'V1' }, { restaurant: 'store-1' } as unknown as GraphQLContext))
      .toEqual({ success: false, message: expect.stringMatching(message), data: null })
  })

  it('un error interno no llega a la pantalla', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    jest.mocked(loadReceiptSettings).mockRejectedValueOnce(new Error('SQLITE_ERROR: no such table tenant_x.receipt'))
    const res = await printResolvers.Mutation.printSaleTicket(null, { saleId: 'V1' }, { restaurant: 'store-1' } as unknown as GraphQLContext)

    expect(res).toMatchObject({ success: false, message: expect.stringContaining('No se pudo preparar el comprobante') })
    expect(res.message).not.toContain('SQLITE')
    log.mockRestore()
  })
})
