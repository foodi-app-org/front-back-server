import { SequelizeWhatsappSessionModel, WhatsappSessionScope } from '@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import { getWhatsappGateway } from '@modules/whatsapp_sessions/infrastructure/gateway'
import { assertFeatureAvailable } from '@shared/infrastructure/authorization/feature-gates'
import { getTenantName } from '@shared/utils/tenant.utils'
import { GraphQLError } from 'graphql'

import type { ChannelState, NotificationChannel } from '../domain/order-notifications.ports'

/** WhatsApp del comercio a través del servicio multi-sesión que ya usa el POS. */
export const whatsappChannel = (storeId: string): NotificationChannel => ({
  state: async () => {
    try {
      await assertFeatureAvailable(storeId, 'whatsapp.access')
    } catch (error) {
      if (error instanceof GraphQLError && error.extensions.code === 'FEATURE_LOCKED') return { state: 'LOCKED', sessionId: null }
      throw error
    }
    const row = await SequelizeWhatsappSessionModel.schema(getTenantName(storeId)).findOne({
      where: { idStore: storeId, scope: WhatsappSessionScope.STORE }, attributes: ['remoteSessionId'], raw: true
    }) as unknown as { remoteSessionId: string } | null

    if (!row) return { state: 'NOT_LINKED', sessionId: null }

    const live = await getWhatsappGateway().status(row.remoteSessionId)
    const state = ((): ChannelState => {
      if (live.status === 'unavailable') return 'UNAVAILABLE'
      // Navegador vinculado pero sin conexión con WhatsApp: no es un canal listo.
      if (live.status === 'ready') return live.health === 'degraded' ? 'NO_INTERNET' : 'CONNECTED'
      if (live.phase === 'reauth_required' || live.status === 'qr_pending') return 'NOT_LINKED'
      if (live.status === 'connecting' || live.status === 'authenticated' || live.phase === 'reconnecting') return 'CONNECTING'

      return live.linked === false ? 'NOT_LINKED' : 'DISCONNECTED'
    })()

    return { state, sessionId: row.remoteSessionId }
  },
  send: async (sessionId, phone, message) => {
    const result = await getWhatsappGateway().send(sessionId, phone, message)

    return result.ok ? 'OK' : result.reason
  }
})
