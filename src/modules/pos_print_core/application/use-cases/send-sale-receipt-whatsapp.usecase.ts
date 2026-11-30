import type { WhatsappGatewayPort } from '../../../whatsapp_sessions/domain/whatsapp-gateway.port'
import {
  buildWhatsappReceiptText,
  normalizeWhatsappPhone,
  type WhatsappReceiptData
} from '../../domain/services/whatsapp-receipt.service'

export type ReceiptSenderScope = 'USER' | 'STORE'

export interface SendSaleReceiptInput {
  saleCode: string
  phone: string
  sender: ReceiptSenderScope
}

export type SendSaleReceiptStatus =
  | 'SENT'
  | 'INVALID_PHONE'
  | 'SALE_NOT_FOUND'
  | 'SENDER_NOT_AVAILABLE'
  | 'RATE_LIMITED'
  | 'FAILED'

export interface SendSaleReceiptResult {
  success: boolean
  status: SendSaleReceiptStatus
  message: string
  phone: string | null
}

export interface SendSaleReceiptDeps {
  /** Datos de la venta del comercio actual; null si no existe. */
  loadSale: (saleCode: string) => Promise<WhatsappReceiptData | null>
  /** Igual que las invitaciones: re-verifica permiso y conexión justo antes de enviar. */
  resolveSender: (scope: ReceiptSenderScope) => Promise<{ remoteSessionId: string | null, ready: boolean }>
  gateway: Pick<WhatsappGatewayPort, 'send'>
  /** Protege el número de un bloqueo por envíos masivos. true = permitido. */
  allow?: () => boolean
}

/**
 * Envía la factura de una venta por WhatsApp desde "Mi WhatsApp" o el
 * WhatsApp del comercio, con el mismo camino que las invitaciones de empleados.
 */
export class SendSaleReceiptWhatsappUseCase {
  constructor (private readonly deps: SendSaleReceiptDeps) {}

  async execute (input: SendSaleReceiptInput): Promise<SendSaleReceiptResult> {
    const phone = normalizeWhatsappPhone(input.phone)
    if (!phone) {
      return { success: false, status: 'INVALID_PHONE', message: 'Ingresa un número de WhatsApp válido con indicativo de país.', phone: null }
    }

    const saleCode = String(input.saleCode ?? '').trim()
    const sale = saleCode ? await this.deps.loadSale(saleCode) : null
    if (!sale) {
      return { success: false, status: 'SALE_NOT_FOUND', message: 'No encontramos esa venta en este comercio.', phone }
    }

    if (this.deps.allow && !this.deps.allow()) {
      return { success: false, status: 'RATE_LIMITED', message: 'Enviaste muchas facturas por WhatsApp en poco tiempo. Espera un momento para proteger tu número.', phone }
    }

    const scope: ReceiptSenderScope = input.sender === 'STORE' ? 'STORE' : 'USER'
    const sender = await this.deps.resolveSender(scope)
    if (!sender.remoteSessionId) {
      return {
        success: false,
        status: 'SENDER_NOT_AVAILABLE',
        message: scope === 'STORE' ? 'No tienes acceso al WhatsApp del comercio o no está vinculado.' : 'Primero vincula tu WhatsApp.',
        phone
      }
    }
    if (!sender.ready) {
      return { success: false, status: 'SENDER_NOT_AVAILABLE', message: 'El WhatsApp seleccionado no está conectado. Escanea el QR e inténtalo de nuevo.', phone }
    }

    try {
      const result = await this.deps.gateway.send(sender.remoteSessionId, phone, buildWhatsappReceiptText(sale))
      if (!result.ok) {
        return { success: false, status: 'FAILED', message: result.message || 'No fue posible enviar la factura.', phone }
      }
    } catch (cause) {
      return { success: false, status: 'FAILED', message: cause instanceof Error ? cause.message.slice(0, 250) : 'No fue posible enviar la factura.', phone }
    }

    return { success: true, status: 'SENT', message: `Factura enviada por WhatsApp a +${phone}.`, phone }
  }
}

/** Ventana deslizante en memoria por comercio (por hora). */
export const createHourlyLimiter = (limit: number, now: () => number = Date.now) => {
  const hits = new Map<string, number[]>()
  return (key: string): boolean => {
    const since = now() - 3600_000
    const recent = (hits.get(key) ?? []).filter(at => at > since)
    if (recent.length >= limit) {
      hits.set(key, recent)
      return false
    }
    recent.push(now())
    hits.set(key, recent)
    return true
  }
}
