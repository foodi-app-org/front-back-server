import { createWhatsappSendLimits } from '@modules/whatsapp_sessions/application/whatsapp-sessions.service'

import { OrderNotificationsService } from '../../application/order-notifications.service'
import { SequelizeOrderNotificationsRepository } from '../../infrastructure/repositories/sequelize-order-notifications.repository'
import { isFullyRefunded } from '../../infrastructure/sale-state'
import { whatsappChannel } from '../../infrastructure/whatsapp-channel'

/** Mismo tope que los mensajes manuales del panel de WhatsApp (WHATSAPP_MANUAL_SEND_PER_HOUR), con su propia cuenta. */
const { manual: manualQuota } = createWhatsappSendLimits()

/** @param storeId Siempre el de la sesión autenticada. */
export const OrderNotificationsFactory = (storeId: string): OrderNotificationsService => new OrderNotificationsService({
  repository: new SequelizeOrderNotificationsRepository(storeId),
  channel: whatsappChannel(storeId),
  isRefunded: pCodeRef => isFullyRefunded(storeId, pCodeRef),
  allowManual: () => manualQuota(storeId)
})
