import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { OrderNotificationError, type SettingsView } from '../../../application/order-notifications.service'
import { stageLabel } from '../../../domain/message-template'
import type { OrderNotification } from '../../../domain/order-notifications.ports'
import { scheduleOrderNotifications } from '../../../infrastructure/dispatcher'
import { publishOrderNotifications } from '../../../infrastructure/realtime/order-notifications-events'
import { OrderNotificationsFactory } from '../../../main/factories/order-notifications.factory'

const MAX_CODES = 300
const iso = (ms: number | null): string | null => ms === null ? null : new Date(ms).toISOString()

export const notificationView = ({ toStatusId, stageName, createdAtMs, nextAttemptAtMs, processedAtMs, ...row }: OrderNotification) => ({
  ...row,
  statusId: toStatusId,
  stageName: stageLabel(stageName),
  createdAt: iso(createdAtMs),
  sendAt: row.status === 'PENDING' ? iso(nextAttemptAtMs) : null,
  sendInMs: row.status === 'PENDING' ? Math.max(0, nextAttemptAtMs - Date.now()) : null,
  processedAt: iso(processedAtMs)
})

const rejected = (error: unknown) => {
  // Contrato con el cliente: se informa como error de GraphQL, no en la respuesta.
  if (error instanceof OrderNotificationError && error.code === 'TOO_SOON') throw new GraphQLError(error.message, { extensions: { code: error.code } })
  if (error instanceof OrderNotificationError) return { success: false, message: error.message, code: error.code, settings: null, notification: null }
  throw error
}
const settingsMutation = async (context: GraphQLContext, work: (service: ReturnType<typeof OrderNotificationsFactory>, actorId: string) => Promise<SettingsView>, message: (view: SettingsView) => string) => {
  const actor = sessionActor(context)

  requirePermission(context, 'whatsapp', 'update')
  try {
    const settings = await work(OrderNotificationsFactory(actor.storeId), actor.id)

    await publishOrderNotifications(context.pubsub, actor.storeId, 'SETTINGS')

    return { success: true, message: message(settings), code: null, settings }
  } catch (error) { return rejected(error) }
}

export const orderNotificationsResolvers = {
  OrderBoardMoveResult: {
    notification: (move: { notification?: OrderNotification | null }) => move.notification ? notificationView(move.notification) : null
  },
  Query: {
    orderNotificationSettings: async (_: unknown, __: unknown, context: GraphQLContext) => OrderNotificationsFactory(sessionActor(context).storeId).settings(),
    orderNotificationChannel: async (_: unknown, __: unknown, context: GraphQLContext) => OrderNotificationsFactory(sessionActor(context).storeId).channelState(),
    orderNotificationStatuses: async (_: unknown, { pCodeRefs }: { pCodeRefs: string[] }, context: GraphQLContext) =>
      (await OrderNotificationsFactory(sessionActor(context).storeId).latest([...new Set(pCodeRefs)].slice(0, MAX_CODES))).map(notificationView),
    orderNotificationHistory: async (_: unknown, { pCodeRef }: { pCodeRef: string }, context: GraphQLContext) =>
      (await OrderNotificationsFactory(sessionActor(context).storeId).history(pCodeRef)).map(notificationView),
    orderNotificationPreview: async (_: unknown, { pCodeRef }: { pCodeRef: string }, context: GraphQLContext) => {
      try {
        const preview = await OrderNotificationsFactory(sessionActor(context).storeId).preview(pCodeRef)

        return { ...preview, lastNotice: preview.lastNotice && notificationView(preview.lastNotice) }
      } catch (error) {
        if (error instanceof OrderNotificationError) return null
        throw error
      }
    }
  },
  Mutation: {
    setOrderNotificationsEnabled: async (_: unknown, { enabled }: { enabled: boolean }, context: GraphQLContext) =>
      settingsMutation(context, (service, actorId) => service.setEnabled(enabled, actorId),
        view => view.enabled ? 'Avisos automáticos activados.' : 'Avisos automáticos desactivados. Tus mensajes se conservan.'),
    updateOrderNotificationStage: async (_: unknown, input: { statusId: string, enabled?: boolean | null, template?: string | null }, context: GraphQLContext) =>
      settingsMutation(context, (service, actorId) => service.updateStage(input, actorId), () => 'Etapa guardada.'),
    sendOrderNotification: async (_: unknown, input: { pCodeRef: string, stageId: string, requestId: string, seenNoticeId?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      requirePermission(context, 'whatsapp', 'read')
      try {
        const notification = await OrderNotificationsFactory(actor.storeId).send(input, actor.id)

        if (notification.status === 'PENDING') scheduleOrderNotifications(actor.storeId, notification.nextAttemptAtMs)
        await publishOrderNotifications(context.pubsub, actor.storeId, 'ORDERS', [notification.pCodeRef])

        return { success: true, message: 'Enviando el aviso.', code: null, notification: notificationView(notification) }
      } catch (error) { return rejected(error) }
    },
    sendOrderNotificationNow: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      try {
        const notification = await OrderNotificationsFactory(actor.storeId).sendNow(id)

        scheduleOrderNotifications(actor.storeId, notification.nextAttemptAtMs)
        await publishOrderNotifications(context.pubsub, actor.storeId, 'ORDERS', [notification.pCodeRef])

        return { success: true, message: 'Enviando el aviso.', code: null, notification: notificationView(notification) }
      } catch (error) { return rejected(error) }
    },
    cancelOrderNotification: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      try {
        const notification = await OrderNotificationsFactory(actor.storeId).cancel(id)

        await publishOrderNotifications(context.pubsub, actor.storeId, 'ORDERS', [notification.pCodeRef])

        return { success: true, message: 'No se avisará al cliente de este cambio.', code: null, notification: notificationView(notification) }
      } catch (error) { return rejected(error) }
    },
    setOrderNotificationOptOut: async (_: unknown, { pCodeRef, optedOut }: { pCodeRef: string, optedOut: boolean }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      try {
        await OrderNotificationsFactory(actor.storeId).setOptOut(pCodeRef, optedOut, actor.id)

        return { success: true, message: optedOut ? 'Este cliente no recibirá avisos de sus pedidos.' : 'Este cliente volverá a recibir avisos.', code: null, notification: null }
      } catch (error) { return rejected(error) }
    }
  }
}
