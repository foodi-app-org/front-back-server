import type { Transport } from '../infrastructure/nequi/https-transport'

/**
 * Doble de Nequi SOLO para pruebas: responde con la forma de la especificación publicada (QR Payments v2, 2026-03-09).
 * Reemplaza el transporte, así que ejercita la pasarela real. Nada de lo que ocurre aquí es un pago certificado.
 */
type Payment = { value: string, status: '33' | '35', trnId: string, cancelled?: boolean, reversed?: boolean, merchant: string }
/** `REJECTS_REVERSE`: responde todo y niega el reverso. `BLIND_REJECTS`: ni siquiera confirma el estado. `LOSES_REVERSE`: el reverso no contesta. */
type Fault = 'REJECTS_REVERSE' | 'BLIND_REJECTS' | 'LOSES_REVERSE' | 'TIMEOUT' | 'NO_NETWORK' | 'HTTP_500' | 'UNKNOWN_CODE' | 'WRONG_MESSAGE'

export class NequiSimulator {
  readonly payments = new Map<string, Payment>()

  readonly calls: Array<{ operation: string, host: string, body: Record<string, any>, headers: Record<string, string> }> = []

  fault: Fault | null = null

  /** Se ejecuta antes de responder una consulta: permite intercalar otra operación. */
  beforeStatus: (() => Promise<void>) | null = null

  /** Se ejecuta con el reverso ya enviado y sin responder. */
  beforeReverse: (() => Promise<void>) | null = null

  tokens = 0

  /** Nequi dejó de aceptar estas claves, también con un token vigente. */
  revoke (clientId: string): void { delete this.keys[clientId] }

  constructor (private readonly keys: Record<string, string>, private sequence = 0) {}

  pay (qrValue: string, change: Partial<Payment> = {}): void {
    const payment = this.payments.get(qrValue)

    if (!payment) throw new Error('QR desconocido')
    Object.assign(payment, { status: '35', trnId: `      M${String(++this.sequence)}` }, change)
  }

  count (operation: string): number { return this.calls.filter(call => call.operation === operation).length }

  readonly transport: Transport = async (url, { headers, body }) => {
    const { host, pathname } = new URL(url)

    if (this.fault === 'NO_NETWORK') return { kind: 'NOT_SENT', code: 'ENOTFOUND' }
    if (pathname === '/oauth2/token') {
      this.tokens += 1
      const [id, secret] = Buffer.from(headers.Authorization.slice(6), 'base64').toString().split(':')

      return this.keys[id] === secret ? { kind: 'REPLY', status: 200, body: JSON.stringify({ access_token: `token-${id}`, expires_in: 3600, token_type: 'Bearer' }) } : { kind: 'REPLY', status: 403, body: '' }
    }
    const request = JSON.parse(body).RequestMessage
    const operation: string = request.RequestHeader.Destination.ServiceOperation
    const input = Object.values(request.RequestBody.any)[0] as Record<string, string>

    this.calls.push({ operation, host, body: input, headers })
    if (!(headers.Authorization.replace('Bearer token-', '') in this.keys)) return { kind: 'REPLY', status: 401, body: '' }
    if (operation === 'getStatusPayment') await this.beforeStatus?.()
    if (operation === 'reverseTransaction') await this.beforeReverse?.()
    if (this.fault === 'LOSES_REVERSE' && operation === 'reverseTransaction') return { kind: 'UNCERTAIN', code: 'TIMEOUT' }
    if (this.fault === 'BLIND_REJECTS' && operation !== 'reverseTransaction') return { kind: 'REPLY', status: 500, body: '' }
    if (this.fault === 'TIMEOUT') return { kind: 'UNCERTAIN', code: 'TIMEOUT' }
    if (this.fault === 'HTTP_500') return { kind: 'REPLY', status: 500, body: '{"message":"Internal server error"}' }
    const reply = (code: string, any: Record<string, unknown> = {}) => ({
      kind: 'REPLY' as const, status: 200,
      body: JSON.stringify({ ResponseMessage: { ResponseHeader: { Channel: 'PQR03-C001', ResponseDate: new Date().toISOString(), Status: { StatusCode: code, StatusDesc: code === '0' ? 'SUCCESS' : 'Rechazo' }, MessageID: this.fault === 'WRONG_MESSAGE' ? 'otro' : request.RequestHeader.MessageID, ClientID: 'POS', Destination: request.RequestHeader.Destination }, ResponseBody: { any } } })
    })

    if (operation === 'reverseTransaction' && ['REJECTS_REVERSE', 'BLIND_REJECTS'].includes(this.fault ?? '')) return reply('20-08A')
    if (this.fault === 'UNKNOWN_CODE') return reply('99-NUEVO')
    if (operation === 'generateCodeQR') {
      const transactionId = `C001-10011-${String(++this.sequence).padStart(10, '0')}`
      const qrValue = `000201010212530317054${input.value}5802CO9021${transactionId}`

      this.payments.set(qrValue, { value: input.value, status: '33', trnId: '', merchant: input.code })

      return reply('0', { generateCodeQRRS: { qrValue, transactionId } })
    }
    const payment = this.payments.get(input.qrValue)

    if (!payment) return reply('2-CCSB000079')
    if (operation === 'reverseTransaction') { payment.reversed = true; payment.cancelled = true

      return reply('0', { reversionRS: {} }) }
    if (payment.cancelled) return reply('10-455')

    return reply('0', { getStatusPaymentRS: { status: payment.status, name: 'Comercio', value: payment.value, date: 'Diciembre 28 - 2026 | 10:18 AM', trnId: payment.trnId, originMoney: [], ipAddress: '' } })
  }
}
