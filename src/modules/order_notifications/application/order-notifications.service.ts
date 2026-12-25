import {
 defaultTemplate, MAX_TEMPLATE_LENGTH,renderTemplate, stageLabel, TEMPLATE_VARIABLES, TemplateError, validateTemplate
} from '../domain/message-template'
import type { NotificationReason } from '../domain/notification-policy'
import type {
 ChannelState, NotificationChannel, OrderNotification, OrderNotificationsRepository
} from '../domain/order-notifications.ports'

export type NotificationErrorCode =
  | TemplateError['code'] | NotificationReason
  | 'STAGE_NOT_FOUND' | 'ORDER_NOT_FOUND' | 'NO_STAGE' | 'STAGE_CHANGED' | 'CHANNEL_NOT_READY' | 'NOT_FOUND' | 'ALREADY_SENT' | 'INVALID_INPUT' | 'TOO_SOON'

export class OrderNotificationError extends Error {
  constructor (readonly code: NotificationErrorCode, message: string) {
    super(message)
    this.name = 'OrderNotificationError'
  }
}

const BLOCKED: Partial<Record<NotificationReason, string>> = {
  NO_CLIENT: 'Este pedido no tiene un cliente asignado.',
  NO_PHONE: 'El cliente no tiene número de teléfono.',
  INVALID_PHONE: 'El número del cliente no es válido para WhatsApp.',
  OPTED_OUT: 'Este cliente pidió no recibir avisos.',
  ORDER_CLOSED: 'El pedido fue rechazado, cancelado o devuelto: ya no se informa su seguimiento.'
}

/** Propuesta inicial: todas menos la primera (el cliente acaba de pedir). */
const suggested = (index: number, total: number): boolean => index > 0 || total === 1

export interface SettingsView {
  enabled: boolean
  configured: boolean
  maxLength: number
  variables: ReadonlyArray<{ key: string, label: string, sample: string }>
  stages: Array<{ statusId: string, name: string, enabled: boolean, template: string, defaultTemplate: string }>
}

export interface OrderNotificationsDeps {
  repository: OrderNotificationsRepository
  channel: NotificationChannel
  isRefunded: (pCodeRef: string) => Promise<boolean>
  /** Reserva un lugar del cupo manual por hora y devuelve cómo liberarlo; null = agotado. */
  allowManual: () => (() => void) | null
  now?: () => number
}

export class OrderNotificationsService {
  private readonly now: () => number

  constructor (private readonly deps: OrderNotificationsDeps) { this.now = deps.now ?? Date.now }

  async settings (): Promise<SettingsView> {
    const [settings, stages, storeName] = await Promise.all([this.deps.repository.settings(), this.deps.repository.stages(), this.deps.repository.storeName()])

    return {
      enabled: settings.enabled,
      configured: settings.configured,
      maxLength: MAX_TEMPLATE_LENGTH,
      variables: TEMPLATE_VARIABLES.map(variable => variable.key === 'nombre_comercio' ? { ...variable, sample: storeName } : variable),
      stages: stages.map((stage, index) => {
        const saved = settings.stages.find(item => item.statusId === stage.statusId)
        const fallback = defaultTemplate(stage.name)

        return { ...stage, enabled: saved?.enabled ?? (!settings.configured && suggested(index, stages.length)), template: saved?.template ?? fallback, defaultTemplate: fallback }
      })
    }
  }

  async channelState (): Promise<ChannelState> { return (await this.deps.channel.state()).state }

  /**
   * La primera vez propone avisar en todas las etapas menos la primera (el cliente acaba de pedir).
   * Apagarlo conserva las preferencias y descarta lo que aún no salió.
   */
  async setEnabled (enabled: boolean, actorId: string): Promise<SettingsView> {
    await this.deps.repository.setEnabled(enabled, actorId, stages => stages.map((stage, index) => (
      { statusId: stage.statusId, enabled: suggested(index, stages.length), template: defaultTemplate(stage.name) })))

    return this.settings()
  }

  /** La primera edición guarda el texto completo: renombrar la etapa después no cambia el mensaje. */
  async updateStage (input: { statusId: string, enabled?: boolean | null, template?: string | null }, actorId: string): Promise<SettingsView> {
    const current = (await this.settings()).stages.find(stage => stage.statusId === input.statusId)

    if (!current) throw new OrderNotificationError('STAGE_NOT_FOUND', 'La etapa ya no existe. Actualiza la página.')
    try {
      const template = input.template === undefined || input.template === null ? undefined : validateTemplate(input.template)

      await this.deps.repository.saveStage({ statusId: input.statusId, enabled: input.enabled ?? undefined, template }, actorId, { enabled: current.enabled, template: current.template })
    } catch (error) {
      if (error instanceof TemplateError) throw new OrderNotificationError(error.code, error.message)
      throw error
    }

    return this.settings()
  }

  /** Mensaje exacto que recibiría el cliente ahora, y por qué no se podría enviar. */
  async preview (pCodeRef: string) {
    const [order, settings, storeName, refunded, channel, history] = await Promise.all([
      this.deps.repository.order(pCodeRef), this.deps.repository.settings(), this.deps.repository.storeName(),
      this.deps.isRefunded(pCodeRef), this.channelState(), this.deps.repository.history(pCodeRef, 20)
    ])

    if (!order) throw new OrderNotificationError('ORDER_NOT_FOUND', 'No encontramos ese pedido en tu comercio.')
    const { recipient, stageId, stageName } = order
    const template = settings.stages.find(stage => stage.statusId === stageId)?.template ?? defaultTemplate(stageName ?? '')
    const blocked: NotificationErrorCode | null = order.closed || refunded ? 'ORDER_CLOSED' : !stageId ? 'NO_STAGE' : recipient.issue

    return {
      pCodeRef,
      stageId,
      stageName: stageName ? stageLabel(stageName) : null,
      message: stageId
        ? renderTemplate(template, { nombre_cliente: recipient.name, codigo_pedido: pCodeRef, nombre_comercio: storeName, nombre_etapa: stageName })
        : null,
      recipientName: recipient.fullName,
      recipientTail: recipient.tail,
      hasClient: recipient.clientId !== null,
      optedOut: recipient.issue === 'OPTED_OUT',
      channel,
      blockedCode: blocked,
      blockedMessage: blocked === 'NO_STAGE' ? 'Mueve el pedido a una etapa de seguimiento para informar su estado.' : blocked ? BLOCKED[blocked as NotificationReason] ?? null : null,
      lastNotice: history.find(item => item.toStatusId === stageId && ['SENDING', 'SENT', 'UNCONFIRMED'].includes(item.status)) ?? null
    }
  }

  /**
   * Aviso pedido por una persona; no depende del interruptor general ni del de la etapa.
   * `requestId` identifica la solicitud: repetirla devuelve el mismo aviso.
   */
  async send (input: { pCodeRef: string, stageId: string, requestId: string }, actorId: string): Promise<OrderNotification> {
    if (!/^[A-Za-z0-9-]{16,64}$/.test(input.requestId)) throw new OrderNotificationError('INVALID_INPUT', 'La solicitud no es válida. Vuelve a abrir el aviso.')
    const dedupeKey = `manual:${input.requestId}`
    const existing = await this.deps.repository.byKey(dedupeKey)

    if (existing) return existing
    const preview = await this.preview(input.pCodeRef)

    if (preview.blockedCode) throw new OrderNotificationError(preview.blockedCode, preview.blockedMessage ?? 'No se puede avisar a este cliente.')
    const moved = (): never => { throw new OrderNotificationError('STAGE_CHANGED', 'El pedido cambió de etapa. Revisa el mensaje antes de enviarlo.') }

    if (preview.stageId !== input.stageId || !preview.message) return moved()
    if (preview.channel !== 'CONNECTED') throw new OrderNotificationError('CHANNEL_NOT_READY', 'El WhatsApp del comercio no está conectado.')
    const release = this.deps.allowManual()

    if (!release) throw new OrderNotificationError('RATE_LIMITED', 'Enviaste muchos avisos en poco tiempo. Espera un momento para proteger tu número.')

    let added: Awaited<ReturnType<OrderNotificationsRepository['addManual']>> = null

    try {
      added = await this.deps.repository.addManual({
        dedupeKey, pCodeRef: input.pCodeRef, stageId: input.stageId, stageName: preview.stageName ?? '', actorId,
        message: preview.message, recipientTail: preview.recipientTail, nowMs: this.now()
      })
    } finally {
      // Sin aviso registrado no hay envío que contar.
      if (!added || typeof added === 'string') release()
    }
    if (added === 'IN_FLIGHT') throw new OrderNotificationError('TOO_SOON', 'Hay otro aviso de este pedido saliendo. Espera a que termine.')
    if (added === 'TOO_SOON') throw new OrderNotificationError('TOO_SOON', 'Acabas de avisar a este cliente. Espera un par de minutos antes de enviarle otro mensaje.')

    return added ?? moved()
  }

  /** «No avisar» de un cambio concreto, mientras no haya salido. */
  async cancel (id: string): Promise<OrderNotification> {
    const result = await this.deps.repository.cancel(id, this.now())

    if (!result) throw new OrderNotificationError('NOT_FOUND', 'No encontramos ese aviso.')
    if (result.status === 'SENDING' || result.status === 'SENT' || result.status === 'UNCONFIRMED') {
      throw new OrderNotificationError('ALREADY_SENT', 'El aviso ya había salido.')
    }

    return result
  }

  async setOptOut (pCodeRef: string, optedOut: boolean, actorId: string): Promise<void> {
    const order = await this.deps.repository.order(pCodeRef)

    if (!order?.recipient.clientId) throw new OrderNotificationError('NO_CLIENT', BLOCKED.NO_CLIENT!)
    await this.deps.repository.setOptOut(order.recipient.clientId, optedOut, actorId)
  }

  latest (pCodeRefs: readonly string[]): Promise<OrderNotification[]> { return this.deps.repository.latest(pCodeRefs) }

  history (pCodeRef: string): Promise<OrderNotification[]> { return this.deps.repository.history(pCodeRef, 50) }
}
