import { type SaleNoticeDeps,WhatsappSaleNoticeService } from '../application/whatsapp-sale-notice.service'
import { buildSaleNoticeText } from '../domain/sale-notice'
import { toSaleNoticeSettings } from '../infrastructure/sale-notice'

const SALE = { pCodeRef: 'T-61449539', total: '45000.00' }
const deps = (overrides: Partial<SaleNoticeDeps> = {}) => {
  const send = jest.fn(async () => ({ ok: true as const }))
  const log = jest.fn()
  const base: SaleNoticeDeps = {
    readSettings: async () => ({ enabled: true, currency: 'COP', numberFormat: 'es-CO' }),
    storeSession: async () => ({ remoteSessionId: 'remote-1', phone: '573001112233' }),
    gateway: { status: async () => ({ status: 'ready', phone: '573009998877' }) as never, send },
    allow: () => true,
    log,
    ...overrides
  }

  return { base, send, log }
}

describe('aviso de venta al WhatsApp del comercio', () => {
  it('texto con código y total en la moneda del comercio', () => {
    expect(buildSaleNoticeText(SALE, { currency: 'COP', numberFormat: 'es-CO' }))
      .toBe('Nueva venta registrada\nVenta: T-61449539\nTotal: $45.000')
    // Centavos: nunca se redondean al peso.
    expect(buildSaleNoticeText({ pCodeRef: 'T-2', total: '45000.50' }, { currency: 'COP', numberFormat: 'es-CO' }))
      .toContain('Total: $45.000,50')
    expect(buildSaleNoticeText({ pCodeRef: 'T-1', total: '12.5' }, { currency: 'USD', numberFormat: 'en-US' }))
      .toContain('Total: $12.50')
  })

  it('envía desde la sesión del comercio a su propio número (el de la sesión en vivo)', async () => {
    const { base, send, log } = deps()

    await expect(new WhatsappSaleNoticeService(base).notify('store-1', SALE)).resolves.toBe('SENT')
    expect(send).toHaveBeenCalledWith('remote-1', '573009998877', 'Nueva venta registrada\nVenta: T-61449539\nTotal: $45.000')
    expect(log).toHaveBeenCalledWith('SENT', 'store-1', 'T-61449539', undefined)
  })

  it('apagado: no consulta la sesión ni envía', async () => {
    const storeSession = jest.fn()
    const { base, send } = deps({ readSettings: async () => ({ enabled: false, currency: 'COP', numberFormat: 'es-CO' }), storeSession })

    await expect(new WhatsappSaleNoticeService(base).notify('store-1', SALE)).resolves.toBe('DISABLED')
    expect(storeSession).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['NO_SESSION', { storeSession: async () => null }],
    ['NOT_READY', { gateway: { status: async () => ({ status: 'qr', phone: null }) as never, send: jest.fn() } }],
    ['NO_PHONE', { storeSession: async () => ({ remoteSessionId: 'remote-1', phone: null }), gateway: { status: async () => ({ status: 'ready', phone: null }) as never, send: jest.fn() } }],
    ['RATE_LIMITED', { allow: () => false }]
  ] as Array<[string, Partial<SaleNoticeDeps>]>)('%s: no envía y lo registra', async (outcome, overrides) => {
    const { base, send, log } = deps(overrides)

    await expect(new WhatsappSaleNoticeService(base).notify('store-1', SALE)).resolves.toBe(outcome)
    expect(send).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(outcome, 'store-1', 'T-61449539', undefined)
  })

  it('un fallo del proveedor o una excepción nunca lanza', async () => {
    const rejected = deps({ gateway: { status: async () => ({ status: 'ready', phone: '573001112233' }) as never, send: async () => ({ ok: false, reason: 'SESSION_NOT_READY', message: 'x' }) as never } })

    await expect(new WhatsappSaleNoticeService(rejected.base).notify('store-1', SALE)).resolves.toBe('FAILED')
    expect(rejected.log).toHaveBeenCalledWith('FAILED', 'store-1', 'T-61449539', 'SESSION_NOT_READY')

    const thrown = deps({ readSettings: async () => { throw new Error('db caída') } })

    await expect(new WhatsappSaleNoticeService(thrown.base).notify('store-1', SALE)).resolves.toBe('FAILED')
    expect(thrown.log).toHaveBeenCalledWith('FAILED', 'store-1', 'T-61449539', 'db caída')
  })

  it('el ajuste solo cuenta si es true; moneda y formato con valores seguros', () => {
    expect(toSaleNoticeSettings([])).toEqual({ enabled: false, currency: 'COP', numberFormat: 'es-CO' })
    expect(toSaleNoticeSettings([{ key: 'whatsappSaleNotice', value: 'true' }]).enabled).toBe(false)
    expect(toSaleNoticeSettings([
      { key: 'whatsappSaleNotice', value: true }, { key: 'currency', value: 'USD' }, { key: 'numberFormat', value: 'en-US' }
    ])).toEqual({ enabled: true, currency: 'COP', numberFormat: 'en-US' })
  })
})
