import {
  buildWhatsappReceiptText,
  normalizeWhatsappPhone,
  WHATSAPP_RECEIPT_MAX_LENGTH,
  type WhatsappReceiptData
} from '../domain/services/whatsapp-receipt.service'
import {
  createHourlyLimiter,
  SendSaleReceiptWhatsappUseCase,
  type SendSaleReceiptDeps
} from '../application/use-cases/send-sale-receipt-whatsapp.usecase'

const sale: WhatsappReceiptData = {
  storeName: 'Remo comidas',
  code: 'T-123',
  date: '2026-11-30T15:00:00.000Z',
  clientName: 'Ana Gómez',
  lines: [
    { name: 'Hamburguesa', quantity: 2, total: 14000, extras: [{ name: 'Queso', quantity: 1, total: 2000 }], comment: 'sin cebolla' }
  ],
  totals: { subtotal: 14000, totalExtras: 2000, totalDiscounts: 1000, total: 15000 },
  header: 'NIT 123',
  footer: 'Vuelve pronto'
}

describe('buildWhatsappReceiptText', () => {
  it('incluye comercio, referencia, cliente, líneas, extras, nota y totales', () => {
    const text = buildWhatsappReceiptText(sale)
    expect(text).toContain('*Remo comidas*')
    expect(text).toContain('NIT 123')
    // R2.09 (UX-9): sin "factura" suelta; rotulado como documento no fiscal.
    expect(text).toContain('*Comprobante de venta #T-123*')
    expect(text).toContain('_Documento no fiscal — no reemplaza la factura electrónica / documento equivalente POS_')
    expect(text.replace('no reemplaza la factura electrónica', '')).not.toMatch(/factura/i)
    expect(text).toContain('Cliente: Ana Gómez')
    expect(text).toMatch(/• 2 × Hamburguesa — \$ ?14\.000/)
    expect(text).toMatch(/\+ 1 × Queso — \$ ?2\.000/)
    expect(text).toContain('_Nota: sin cebolla_')
    expect(text).toMatch(/Descuentos: -\$ ?1\.000/)
    expect(text).toMatch(/\*Total: \$ ?15\.000\*/)
    expect(text).toContain('Vuelve pronto')
  })

  it('sin pie usa el agradecimiento por defecto y limpia el formato inyectado', () => {
    const text = buildWhatsappReceiptText({ ...sale, footer: null, storeName: '*Mi*_tienda_' })
    expect(text).toContain('¡Gracias por tu compra!')
    expect(text).toContain('*Mitienda*')
  })

  it('recorta pedidos muy largos conservando el total', () => {
    const lines = Array.from({ length: 400 }, (_, index) => ({ name: `Producto ${index}`, quantity: 1, total: 1000 }))
    const text = buildWhatsappReceiptText({ ...sale, lines })
    expect(text.length).toBeLessThanOrEqual(WHATSAPP_RECEIPT_MAX_LENGTH)
    expect(text).toMatch(/\*Total: \$ ?15\.000\*$/)
  })
})

describe('normalizeWhatsappPhone', () => {
  it('agrega 57 a celulares colombianos y rechaza números inválidos', () => {
    expect(normalizeWhatsappPhone('300 123 4567')).toBe('573001234567')
    expect(normalizeWhatsappPhone('+57 300 123 4567')).toBe('573001234567')
    expect(normalizeWhatsappPhone('123')).toBeNull()
  })
})

describe('SendSaleReceiptWhatsappUseCase', () => {
  const deps = (overrides: Partial<SendSaleReceiptDeps> = {}): SendSaleReceiptDeps & { send: jest.Mock } => {
    const send = jest.fn().mockResolvedValue({ ok: true })
    return {
      loadSale: jest.fn().mockResolvedValue(sale),
      resolveSender: jest.fn().mockResolvedValue({ remoteSessionId: 'remote-1', ready: true }),
      gateway: { send },
      send,
      ...overrides
    }
  }

  it('envía el texto de la factura por la sesión elegida al número normalizado', async () => {
    const d = deps()
    const result = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    expect(result).toMatchObject({ success: true, status: 'SENT', phone: '573001234567' })
    expect(d.resolveSender).toHaveBeenCalledWith('STORE')
    expect(d.send).toHaveBeenCalledWith('remote-1', '573001234567', expect.stringContaining('Comprobante de venta #T-123'))
  })

  it('número inválido: no consulta la venta ni envía', async () => {
    const d = deps()
    const result = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-123', phone: '12', sender: 'USER' })
    expect(result.status).toBe('INVALID_PHONE')
    expect(d.loadSale).not.toHaveBeenCalled()
    expect(d.send).not.toHaveBeenCalled()
  })

  it('venta inexistente (u otra tienda): SALE_NOT_FOUND', async () => {
    const d = deps({ loadSale: jest.fn().mockResolvedValue(null) })
    const result = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-999', phone: '3001234567', sender: 'USER' })
    expect(result.status).toBe('SALE_NOT_FOUND')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('remitente sin vincular o desconectado: SENDER_NOT_AVAILABLE', async () => {
    const missing = deps({ resolveSender: jest.fn().mockResolvedValue({ remoteSessionId: null, ready: false }) })
    expect((await new SendSaleReceiptWhatsappUseCase(missing).execute({ saleCode: 'T-1', phone: '3001234567', sender: 'USER' })).message)
      .toBe('Primero vincula tu WhatsApp.')
    const offline = deps({ resolveSender: jest.fn().mockResolvedValue({ remoteSessionId: 'r', ready: false }) })
    const result = await new SendSaleReceiptWhatsappUseCase(offline).execute({ saleCode: 'T-1', phone: '3001234567', sender: 'USER' })
    expect(result.status).toBe('SENDER_NOT_AVAILABLE')
    expect(offline.send).not.toHaveBeenCalled()
  })

  it('error del microservicio: FAILED con su mensaje', async () => {
    const d = deps()
    d.send.mockResolvedValue({ ok: false, reason: 'NUMBER_NOT_ON_WHATSAPP', message: 'El número no tiene WhatsApp.' })
    const result = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-1', phone: '3001234567', sender: 'USER' })
    expect(result).toMatchObject({ success: false, status: 'FAILED', message: 'El número no tiene WhatsApp.' })
  })

  it('límite por hora: RATE_LIMITED sin enviar', async () => {
    const d = deps({ allow: () => false })
    const result = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-1', phone: '3001234567', sender: 'USER' })
    expect(result.status).toBe('RATE_LIMITED')
    expect(d.send).not.toHaveBeenCalled()
  })
})

describe('createHourlyLimiter', () => {
  it('permite N por hora y por comercio', () => {
    let now = 0
    const allow = createHourlyLimiter(2, () => now)
    expect(allow('a')).toBe(true)
    expect(allow('a')).toBe(true)
    expect(allow('a')).toBe(false)
    expect(allow('b')).toBe(true)
    now = 3600_001
    expect(allow('a')).toBe(true)
  })
})
