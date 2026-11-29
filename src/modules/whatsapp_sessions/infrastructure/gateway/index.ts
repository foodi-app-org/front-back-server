import type { WhatsappGatewayPort } from '../../domain/whatsapp-gateway.port'
import { HttpWhatsappGateway } from './http-whatsapp.gateway'

let gateway: WhatsappGatewayPort = new HttpWhatsappGateway()

export const getWhatsappGateway = (): WhatsappGatewayPort => gateway

/** Test seam: replaces the HTTP adapter with a fake. */
export const setWhatsappGateway = (next: WhatsappGatewayPort): void => {
  gateway = next
}
