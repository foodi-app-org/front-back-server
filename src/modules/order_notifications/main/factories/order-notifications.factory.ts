import { OrderNotificationsService } from '../../application/order-notifications.service'
import { SequelizeOrderNotificationsRepository } from '../../infrastructure/repositories/sequelize-order-notifications.repository'
import { isFullyRefunded } from '../../infrastructure/sale-state'
import { whatsappChannel } from '../../infrastructure/whatsapp-channel'

/** @param storeId Siempre el de la sesión autenticada. */
export const OrderNotificationsFactory = (storeId: string): OrderNotificationsService => new OrderNotificationsService({
  repository: new SequelizeOrderNotificationsRepository(storeId),
  channel: whatsappChannel(storeId),
  isRefunded: pCodeRef => isFullyRefunded(storeId, pCodeRef)
})
