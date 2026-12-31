import {
 buildSaleNoticeText, type SaleNotice, type SaleNoticeFormat
} from '../domain/sale-notice'
import type { WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'

export type SaleNoticeOutcome =
  | 'SENT'
  | 'DISABLED'
  | 'NO_SESSION'
  | 'NOT_READY'
  | 'NO_PHONE'
  | 'RATE_LIMITED'
  | 'FAILED'

export interface SaleNoticeDeps {
  /** StoreSettings del comercio; enabled=false si no se pudo leer. */
  readSettings: (idStore: string) => Promise<{ enabled: boolean } & SaleNoticeFormat>
  /** Sesión STORE del comercio, o null si no está vinculada. */
  storeSession: (idStore: string) => Promise<{ remoteSessionId: string, phone: string | null } | null>
  gateway: Pick<WhatsappGatewayPort, 'status' | 'send'>
  /** Tope por comercio para no saturar el número. true = permitido. */
  allow: (idStore: string) => boolean
  /** Solo códigos y conteos: ni teléfonos ni montos en los logs. */
  log: (outcome: SaleNoticeOutcome, idStore: string, pCodeRef: string, detail?: string) => void
}

/**
 * Envía al WhatsApp del comercio el código y el total de una venta ya
 * registrada, si el propietario lo activó. Nunca lanza: la venta ya se guardó.
 * Lo autoriza el ajuste del propietario, no el permiso de quien vende.
 */
export class WhatsappSaleNoticeService {
  constructor (private readonly deps: SaleNoticeDeps) {}

  async notify (idStore: string, sale: SaleNotice): Promise<SaleNoticeOutcome> {
    const outcome = await this.attempt(idStore, sale).catch((error: unknown) => {
      this.deps.log('FAILED', idStore, sale.pCodeRef, error instanceof Error ? error.message.slice(0, 200) : String(error))

      return null
    })

    return outcome ?? 'FAILED'
  }

  private async attempt (idStore: string, sale: SaleNotice): Promise<SaleNoticeOutcome> {
    const settings = await this.deps.readSettings(idStore)

    if (!settings.enabled) return 'DISABLED'
    const done = (outcome: SaleNoticeOutcome, detail?: string): SaleNoticeOutcome => {
      this.deps.log(outcome, idStore, sale.pCodeRef, detail)

      return outcome
    }
    const session = await this.deps.storeSession(idStore)

    if (!session) return done('NO_SESSION')
    const state = await this.deps.gateway.status(session.remoteSessionId)

    if (state.status !== 'ready') return done('NOT_READY')
    const phone = state.phone ?? session.phone

    if (!phone) return done('NO_PHONE')
    if (!this.deps.allow(idStore)) return done('RATE_LIMITED')

    const result = await this.deps.gateway.send(session.remoteSessionId, phone, buildSaleNoticeText(sale, settings))

    return result.ok ? done('SENT') : done('FAILED', result.reason)
  }
}
