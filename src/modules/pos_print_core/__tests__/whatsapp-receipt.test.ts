import {
  buildWhatsappReceiptText,
  normalizeWhatsappPhone,
  splitWhatsappReceipt,
  WHATSAPP_RECEIPT_MAX_LENGTH,
  type WhatsappReceiptData,
  type WhatsappReceiptLine
} from '../domain/services/whatsapp-receipt.service'
import {
  createHourlyLimiter,
  SendSaleReceiptWhatsappUseCase,
  type SendSaleReceiptDeps
} from '../application/use-cases/send-sale-receipt-whatsapp.usecase'

/** Línea resuelta con valores neutros; cada caso fija lo que prueba. */
const line = (overrides: Partial<WhatsappReceiptLine>): WhatsappReceiptLine => ({
  name: 'Producto', sku: null, quantity: 1, unitPrice: 0, gross: 0, free: false, courtesyOriginal: 0,
  options: [], extras: [], note: null, discount: 0, discountPercent: 0, taxes: [], netTotal: null, ...overrides
})

const sale: WhatsappReceiptData = {
  storeName: 'Remo comidas',
  code: 'T-123',
  date: '2026-11-30T15:00:00.000Z',
  clientName: 'Ana Gómez',
  lines: [
    line({ name: 'Hamburguesa', quantity: 2, unitPrice: 7000, gross: 14000, extras: [{ name: 'Queso', quantity: 1, gross: 2000 }], note: 'sin cebolla' })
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

  it('pedidos largos: nunca se recortan, se parten entre líneas en mensajes numerados', () => {
    const lines = Array.from({ length: 400 }, (_, index) => line({ name: `Producto ${index}`, gross: 1000 }))
    const text = buildWhatsappReceiptText({ ...sale, lines })
    const parts = splitWhatsappReceipt(text)
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(WHATSAPP_RECEIPT_MAX_LENGTH)
    expect(parts[0]).toMatch(/\(1\/\d+\)$/)
    expect(parts.map(part => part.replace(/\n\(\d+\/\d+\)$/, '')).join('\n')).toBe(text)
    expect(splitWhatsappReceipt('corto')).toEqual(['corto'])
  })

  it('montos exactos con centavos, como el ticket; enteros sin decimales', () => {
    const text = buildWhatsappReceiptText({
      ...sale,
      lines: [line({ name: 'Queso por peso', quantity: 0.75, unitPrice: 12345.5, gross: 9259.13 })],
      totals: { subtotal: 9259.13, total: 10259.13, tip: 1000 }
    })
    expect(text).toContain('• 0,75 × Queso por peso — $9.259,13')
    expect(text).toContain('$12.345,50 c/u')
    expect(text).toContain('Propina: $1.000')
    expect(text).toContain('*Total: $10.259,13*')
  })

  it('incluye datos del comercio y del cliente, opciones, cortesías, descuentos e impuestos de línea, pagos y cambio', () => {
    const text = buildWhatsappReceiptText({
      ...sale,
      store: { nit: '900.123', address: 'Cra 1 # 2-3', phone: '6011234567' },
      client: { name: 'Ana Gómez', document: '123', phone: '3001234567', address: 'Calle 4' },
      lines: [
        line({ name: 'Combo', gross: 20000, options: [{ name: 'Bebida', choices: ['Cola'] }], discount: 2000, discountPercent: 10, taxes: [{ label: 'INC 8%', amount: 1440 }], netTotal: 19440 }),
        line({ name: 'Postre', free: true, courtesyOriginal: 5000 })
      ],
      totals: {
        subtotal: 18000, totalDiscounts: 2000, total: 19440,
        payments: [{ method: 'Efectivo', amount: 19440, tendered: 20000, change: 560 }]
      }
    })
    expect(text).toContain('NIT 900.123')
    expect(text).toContain('Tel. 6011234567')
    expect(text).toContain('   Doc: 123')
    expect(text).toContain('   Dir: Calle 4')
    expect(text).toContain('◦ Bebida: Cola')
    expect(text).toContain('Descuento 10%: -$2.000')
    expect(text).toContain('+ INC 8%: $1.440')
    expect(text).toContain('*Neto línea: $19.440*')
    expect(text).toContain('_Cortesía (antes $5.000)_')
    expect(text).toContain('*Pago*')
    expect(text).toContain('Efectivo: $19.440')
    expect(text).toContain('Recibido: $20.000')
    expect(text).toContain('Cambio: $560')
    expect(text).toContain('¡Ahorraste $7.000!')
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

  it('lee la venta de la base después de verificar el remitente (justo antes de enviar)', async () => {
    const d = deps()
    await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    const resolved = (d.resolveSender as jest.Mock).mock.invocationCallOrder[0]
    const loaded = (d.loadSale as jest.Mock).mock.invocationCallOrder[0]
    expect(loaded).toBeGreaterThan(resolved)
    expect(d.send.mock.invocationCallOrder[0]).toBeGreaterThan(loaded)
  })

  it('remitente desconectado: no consulta la venta', async () => {
    const d = deps({ resolveSender: jest.fn().mockResolvedValue({ remoteSessionId: 'remote-1', ready: false }) })
    await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    expect(d.loadSale).not.toHaveBeenCalled()
  })

  it('comprobante largo: envía todas las partes en orden; si una falla lo informa', async () => {
    const lines = Array.from({ length: 400 }, (_, index) => line({ name: `Producto ${index}`, gross: 1000 }))
    const d = deps({ loadSale: jest.fn().mockResolvedValue({ ...sale, lines }) })
    const ok = await new SendSaleReceiptWhatsappUseCase(d).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    const total = d.send.mock.calls.length
    expect(total).toBeGreaterThan(1)
    expect(ok.success).toBe(true)
    expect(ok.message).toContain(`en ${total} mensajes`)
    expect(d.send.mock.calls[0][2]).toMatch(new RegExp(`\\(1/${total}\\)$`))

    const failing = deps({ loadSale: jest.fn().mockResolvedValue({ ...sale, lines }) })
    failing.send.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, message: 'Sin conexión.' })
    const partial = await new SendSaleReceiptWhatsappUseCase(failing).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    expect(partial.success).toBe(false)
    expect(partial.message).toContain(`Se enviaron 1 de ${total} partes`)
  })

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

describe('estado financiero en el comprobante', () => {
  const base = { state: 'PAID' as const, refundPending: false, original: 15000, refunded: 0, pendingRefund: 0, net: 15000 }

  it('venta pagada sin devoluciones: no agrega estado', () => {
    expect(buildWhatsappReceiptText({ ...sale, settlement: base })).not.toContain('Estado')
  })

  it('devuelta totalmente: rótulo arriba e importes reembolsados', () => {
    const text = buildWhatsappReceiptText({ ...sale, settlement: { ...base, state: 'FULLY_REFUNDED', refunded: 15000, net: 0, lastRefundAt: '2026-12-13T07:37:00.000Z' } })
    expect(text.indexOf('*Estado: DEVUELTA TOTALMENTE*')).toBeLessThan(text.indexOf('Hamburguesa'))
    expect(text).toContain('Todo el importe de la mercancía fue reembolsado')
    expect(text).toMatch(/Reembolsado: -\$15\.000 \(/)
    expect(text).toContain('*Mercancía vigente: $0*')
  })

  it('corregida: remite al comprobante vigente y no le dice al cliente que le devolvieron todo', () => {
    const text = buildWhatsappReceiptText({ ...sale, replacedBy: 'T-123-V2', settlement: { ...base, state: 'FULLY_REFUNDED', refunded: 15000, net: 0 } })

    expect(text).toContain('*Estado: CORREGIDA*'); expect(text).toContain('El vigente es el #T-123-V2'); expect(text).not.toMatch(/Reembolsado|DEVUELTA/)
  })

  it('devuelta parcialmente con reembolso pendiente', () => {
    const text = buildWhatsappReceiptText({ ...sale, settlement: { ...base, state: 'PARTIALLY_REFUNDED', refundPending: true, refunded: 5000.5, pendingRefund: 2000, net: 9999.5 } })
    expect(text).toContain('*Estado: DEVUELTA PARCIALMENTE*')
    expect(text).toContain('Reembolsado: -$5.000,50')
    expect(text).toContain('*Mercancía vigente: $9.999,50*')
    expect(text).toContain('Reembolso pendiente de confirmar: $2.000')
  })

  it('cancelada: rótulo sin bloque de reembolsos', () => {
    const text = buildWhatsappReceiptText({ ...sale, settlement: { ...base, state: 'CANCELLED', original: 0, net: 0 } })
    expect(text).toContain('*Estado: CANCELADA*')
    expect(text).toContain('No cuenta como venta')
    expect(text).not.toContain('Estado financiero')
  })

  it('si la venta no se puede leer no se envía nada', async () => {
    const send = jest.fn()
    const result = await new SendSaleReceiptWhatsappUseCase({
      loadSale: jest.fn().mockRejectedValue(new Error('db')),
      resolveSender: jest.fn().mockResolvedValue({ remoteSessionId: 'remote-1', ready: true }),
      gateway: { send }
    }).execute({ saleCode: 'T-123', phone: '3001234567', sender: 'STORE' })
    expect(result).toMatchObject({ success: false, status: 'FAILED' })
    expect(send).not.toHaveBeenCalled()
  })
})
