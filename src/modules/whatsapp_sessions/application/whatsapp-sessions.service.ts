import { createHash } from 'node:crypto'
import { GraphQLError } from 'graphql'

import type { StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { hasPermission } from '../../../shared/infrastructure/authorization/permission-catalog'
import { LogInfo, LogWarning } from '../../../shared/utils/logger.utils'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import { ReceivedImage, validateOutgoingContent } from '../domain/outgoing-image'
import type {
 CampaignFailureReason, RemoteSessionPhase, RemoteSessionState, SendFailureReason, WhatsappGatewayPort
} from '../domain/whatsapp-gateway.port'
import {
  SequelizeWhatsappSessionModel,
  WhatsappSessionScope
} from '../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import { rememberWhatsappSession } from '../infrastructure/realtime/whatsapp-session-events'

/** Failure causes the panel can explain; anything else is not forwarded. */
const FAILURE_KINDS = new Set(['LOGGED_OUT', 'AUTH_FAILURE', 'QR_TIMEOUT', 'LAUNCH_TIMEOUT', 'SYNC_TIMEOUT', 'PROFILE_LOCKED', 'BLOCKED', 'CONFLICT', 'BROWSER_CLOSED', 'BROWSER_UNAVAILABLE', 'BROWSER_DOWNLOADING', 'TRANSIENT', 'PROFILE_MISSING'])

export interface WhatsappSessionView {
  id: string
  scope: WhatsappSessionScope
  label: string
  phone: string | null
  status: RemoteSessionState['status']
  ready: boolean
  qr: string | null
  canManage: boolean
  lastStatusAt: Date | null
  /** Detailed lifecycle phase (null with older microservice versions). */
  phase: RemoteSessionPhase | null
  /** Credentials stored on this POS (the phone does not need to scan again). */
  linked: boolean | null
  /** Increases with every new QR: clients replace the image only when it changes. */
  qrGeneration: number | null
  /** The link was revoked or rejected: only a new scan restores it. */
  reauthRequired: boolean
  /** Next automatic reconnection attempt, if one is scheduled. */
  nextRetryAt: string | null
  /** Result notice of the last operation (e.g. unlink not confirmed by WhatsApp). */
  notice: string | null
  /** Messages seen by the session since the service started (null with older services). */
  incomingMessages: number | null
  outgoingMessages: number | null
  /** Cause of the last failure, from a fixed list (null when unknown or recovered). */
  failureKind: string | null
  /** `degraded`: connected browser without WhatsApp connectivity (e.g. no internet). */
  health: 'ok' | 'degraded' | null
}

/** Outcome of a manual send from the store's WhatsApp (never thrown: UNCONFIRMED must reach the UI). */
export interface WhatsappSendOutcome {
  success: boolean
  code: SendFailureReason | 'SENDER_NOT_AVAILABLE' | 'INVALID_INPUT' | 'RATE_LIMITED' | null
  message: string
}

export interface WhatsappCampaignOutcome {
  success: boolean
  code: CampaignFailureReason | 'SENDER_NOT_AVAILABLE' | 'RATE_LIMITED' | null
  message: string
  campaignId: number | null
  totalContacts: number
  queued: number
}

export const MAX_WHATSAPP_MESSAGE_LENGTH = 4096
export const MAX_WHATSAPP_CAMPAIGN_CONTACTS = 1000

/**
 * Reserves one slot of the store's hourly quota: returns null when it is used
 * up, otherwise a function that gives the slot back (idempotent).
 */
export type HourlyQuota = (key: string) => (() => void) | null

/**
 * Sliding hourly window per key, like createHourlyLimiter (pos_print_core),
 * plus release: a send that certainly did not leave must not use up the quota.
 * The slot is reserved before calling the service, so concurrent requests
 * never exceed the cap.
 */
export const createHourlyQuota = (limit: number, now: () => number = Date.now): HourlyQuota => {
  const hits = new Map<string, number[]>()

  return (key) => {
    const recent = (hits.get(key) ?? []).filter(at => at > now() - 3600_000)

    hits.set(key, recent)
    if (recent.length >= limit) return null
    const at = now()

    recent.push(at)
    let released = false

    return () => {
      if (released) return
      released = true
      const current = hits.get(key) ?? []
      const index = current.indexOf(at)

      if (index >= 0) current.splice(index, 1)
    }
  }
}

/**
 * Per-store hourly caps on manual sends and campaigns from the store's number:
 * bursts get the number banned by WhatsApp.
 */
export interface WhatsappSendLimits {
  manual: HourlyQuota
  campaign: HourlyQuota
}

/**
 * Failures that guarantee nothing left: the reserved slot is given back.
 * UNCONFIRMED/UNKNOWN may have been sent and NUMBER_NOT_ON_WHATSAPP queried
 * WhatsApp, so they keep consuming it.
 */
const NOT_SENT = new Set<SendFailureReason | CampaignFailureReason>(['SERVICE_UNAVAILABLE', 'SESSION_NOT_READY', 'CAMPAIGN_RUNNING', 'INVALID_INPUT', 'INVALID_PHONE'])
const perHour = (raw: string | undefined, fallback: number): number => {
  const value = Number(raw ?? fallback)

  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const createWhatsappSendLimits = (env: NodeJS.ProcessEnv = process.env, now?: () => number): WhatsappSendLimits => ({
  manual: createHourlyQuota(perHour(env.WHATSAPP_MANUAL_SEND_PER_HOUR, 60), now),
  campaign: createHourlyQuota(perHour(env.WHATSAPP_CAMPAIGNS_PER_HOUR, 3), now)
})

/** Module-level, like the receipt limiter: shared by every request of this process. */
const defaultSendLimits = createWhatsappSendLimits()
const forbidden = (message = 'No tienes acceso a esta sesión de WhatsApp.'): never => {
  throw new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })
}

/**
 * Deterministic, opaque id for the microservice. Never exposes the tenant or
 * the user, and the same owner always maps to the same LocalAuth folder.
 */
/**
 * Loads the store's sessions into the event relay's directory. The relay only
 * routes events of sessions it knows, and it learns them when a session is
 * read: after a backend restart nobody had read them yet, so every notice was
 * dropped until someone opened the WhatsApp screen. Called when a client
 * subscribes to the store's channel. A failure only leaves routing as before.
 * @param idStore Store whose channel was subscribed.
 */
export const rememberStoreWhatsappSessions = async (idStore: string): Promise<void> => {
  try {
    const rows = await SequelizeWhatsappSessionModel.schema(getTenantName(idStore)).findAll({
      attributes: ['id', 'idStore', 'scope', 'ownerUserId', 'remoteSessionId'],
      where: { idStore }
    })

    for (const row of rows) {
      rememberWhatsappSession(row.remoteSessionId, { idStore: row.idStore, sessionId: row.id, scope: row.scope, ownerUserId: row.ownerUserId })
    }
  } catch (error) {
    LogWarning(`[whatsapp-events] no se pudieron cargar las sesiones del comercio: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const remoteSessionIdFor = (
  idStore: string,
  scope: WhatsappSessionScope,
  ownerUserId: string | null
): string => {
  const digest = createHash('sha256')
    .update(`${idStore}:${scope}:${ownerUserId ?? 'store'}`)
    .digest('hex')
    .slice(0, 40)

  return `vt_${digest}`
}

export class WhatsappSessionsService {
  constructor (
    private readonly access: StoreMembership,
    private readonly gateway: WhatsappGatewayPort,
    private readonly limits: WhatsappSendLimits = defaultSendLimits
  ) {}

  private get model () {
    return SequelizeWhatsappSessionModel.schema(getTenantName(this.access.idStore))
  }

  private canUse (row: SequelizeWhatsappSessionModel): boolean {
    if (row.idStore !== this.access.idStore) return false
    if (row.scope === WhatsappSessionScope.USER) return row.ownerUserId === this.access.userId

    return hasPermission(this.access.permissions, 'whatsapp', 'read')
  }

  private canManage (row: { scope: WhatsappSessionScope, ownerUserId: string | null, idStore: string }): boolean {
    if (row.idStore !== this.access.idStore) return false
    if (row.scope === WhatsappSessionScope.USER) return row.ownerUserId === this.access.userId

    return hasPermission(this.access.permissions, 'whatsapp', 'update')
  }

  private async refresh (row: SequelizeWhatsappSessionModel, state?: RemoteSessionState, notice: string | null = null): Promise<WhatsappSessionView> {
    rememberWhatsappSession(row.remoteSessionId, { idStore: row.idStore, sessionId: row.id, scope: row.scope, ownerUserId: row.ownerUserId })
    const live = state ?? await this.gateway.status(row.remoteSessionId)

    if (live.status !== 'unavailable' && (live.status !== row.status || (live.phone && live.phone !== row.phone))) {
      await row.update({ status: live.status, phone: live.phone ?? row.phone, lastStatusAt: new Date() })
    }

    const manage = this.canManage(row)

    return {
      id: row.id,
      scope: row.scope,
      label: row.scope === WhatsappSessionScope.USER ? 'Mi WhatsApp' : 'WhatsApp del comercio',
      phone: live.phone ?? row.phone,
      status: live.status,
      ready: live.status === 'ready',
      // The QR grants control of the number: only for whoever manages it.
      qr: manage ? live.qr : null,
      canManage: manage,
      lastStatusAt: row.lastStatusAt,
      phase: live.phase ?? null,
      linked: live.linked ?? null,
      qrGeneration: manage ? live.qrGeneration ?? null : null,
      reauthRequired: live.phase === 'reauth_required',
      nextRetryAt: live.nextRetryAt ?? null,
      notice,
      incomingMessages: live.messages?.incoming ?? null,
      outgoingMessages: live.messages?.outgoing ?? null,
      failureKind: live.lastErrorKind && FAILURE_KINDS.has(live.lastErrorKind) ? live.lastErrorKind : null,
      health: live.health === 'ok' || live.health === 'degraded' ? live.health : null
    }
  }

  private async findOwned (id: string): Promise<SequelizeWhatsappSessionModel> {
    const row = await this.model.findOne({ where: { id, idStore: this.access.idStore } })

    if (!row || !this.canUse(row)) return forbidden()

    return row
  }

  /** Senders available to the current user in the active store. */
  async listSenders (): Promise<WhatsappSessionView[]> {
    const rows = await this.model.findAll({ where: { idStore: this.access.idStore } })
    const visible = rows.filter(row => this.canUse(row))

    return await Promise.all(visible.map(row => this.refresh(row)))
  }

  async get (id: string): Promise<WhatsappSessionView> {
    return await this.refresh(await this.findOwned(id))
  }

  /** Creates (or reuses) the session of a scope and starts it to obtain a QR. */
  async link (scope: WhatsappSessionScope): Promise<WhatsappSessionView> {
    const ownerUserId = scope === WhatsappSessionScope.USER ? this.access.userId : null

    if (!this.canManage({ scope, ownerUserId, idStore: this.access.idStore })) {
      return forbidden('No tienes permiso para vincular el WhatsApp del comercio.')
    }

    const remoteSessionId = remoteSessionIdFor(this.access.idStore, scope, ownerUserId)
    const [row] = await this.model.findOrCreate({
      where: { remoteSessionId },
      defaults: {
        idStore: this.access.idStore,
        scope,
        ownerUserId,
        remoteSessionId,
        status: 'connecting',
        createdBy: this.access.userId
      }
    })
    const state = await this.gateway.start(remoteSessionId)

    return await this.refresh(row, state)
  }

  async disconnect (id: string): Promise<WhatsappSessionView> {
    const row = await this.findOwned(id)

    if (!this.canManage(row)) return forbidden()

    // Report only what really happened. A failed unlink is not a no-op: the
    // service may already have stopped the session and unlinked it on WhatsApp
    // while the local credentials could not be removed (or the outcome is unknown).
    const result = await this.gateway.logout(row.remoteSessionId)

    if (!result.ok) {
      throw new GraphQLError(result.message, { extensions: { code: 'WHATSAPP_UNLINK_FAILED' } })
    }
    await row.update({ status: 'disconnected', lastStatusAt: new Date() })
    const notice = result.remote === 'confirmed'
      ? null
      : 'Se eliminó la vinculación de este equipo, pero WhatsApp no lo confirmó. Revisa Dispositivos vinculados en tu teléfono.'

    return await this.refresh(row, { status: 'disconnected', qr: null, phone: row.phone, phase: 'stopped', linked: false }, notice)
  }

  /** Gives up linking (queued, preparing the browser or showing the QR). A phone already accepted stays linked. */
  async cancelLink (id: string): Promise<WhatsappSessionView> {
    const row = await this.findOwned(id)

    if (!this.canManage(row)) return forbidden()

    const result = await this.gateway.cancelLink(row.remoteSessionId)

    if (!result.ok) {
      throw new GraphQLError(result.message, { extensions: { code: 'WHATSAPP_CANCEL_FAILED' } })
    }

    return await this.refresh(row, result.state, result.cancelled
      ? null
      : 'No se canceló: el teléfono ya había quedado vinculado. Si no lo quieres, usa Desvincular.')
  }

  async reconnect (id: string): Promise<WhatsappSessionView> {
    const row = await this.findOwned(id)

    if (!this.canManage(row)) return forbidden()

    const state = await this.gateway.start(row.remoteSessionId)

    return await this.refresh(row, state)
  }

  /**
   * Store session the current user may send from manually (whatsapp:update):
   * sending from the store's number is a management action.
   */
  private async storeSenderForManualSend (
    forbiddenMessage = 'No tienes permiso para enviar mensajes desde el WhatsApp del comercio.'
  ): Promise<{ row: SequelizeWhatsappSessionModel, ready: boolean } | { row: null, message: string }> {
    const row = await this.model.findOne({ where: { idStore: this.access.idStore, scope: WhatsappSessionScope.STORE } })

    if (!row) return { row: null, message: 'Primero vincula el WhatsApp del comercio.' }
    if (!this.canManage(row)) return forbidden(forbiddenMessage)
    const state = await this.gateway.status(row.remoteSessionId)

    await this.refresh(row, state)

    return { row, ready: state.status === 'ready' }
  }

  /**
   * The store's session for an operation that requires managing it (status
   * refreshed). Throws FORBIDDEN without whatsapp:update.
   */
  async managedStoreSession (forbiddenMessage: string): Promise<{ remoteSessionId: string, ready: boolean } | { remoteSessionId: null, message: string }> {
    const sender = await this.storeSenderForManualSend(forbiddenMessage)

    return sender.row ? { remoteSessionId: sender.row.remoteSessionId, ready: sender.ready } : { remoteSessionId: null, message: sender.message }
  }

  /** Manual message from the store's WhatsApp (dashboard). */
  async sendStoreMessage (phone: string, message: string, received?: ReceivedImage | null): Promise<WhatsappSendOutcome> {
    const to = phone.trim()
    const text = message.trim()

    if (!to || to.length > 32) return { success: false, code: 'INVALID_INPUT', message: 'Escribe el número de destino.' }
    const content = validateOutgoingContent(text, MAX_WHATSAPP_MESSAGE_LENGTH, received)

    if (!content.ok) return { success: false, code: 'INVALID_INPUT', message: content.message }
    const sender = await this.storeSenderForManualSend()

    if (!sender.row) return { success: false, code: 'SENDER_NOT_AVAILABLE', message: sender.message }
    if (!sender.ready) return { success: false, code: 'SENDER_NOT_AVAILABLE', message: 'El WhatsApp del comercio no está conectado.' }
    // Reserved before calling the service; given back only when nothing was sent.
    const release = this.limits.manual(this.access.idStore)

    if (!release) {
      return { success: false, code: 'RATE_LIMITED', message: 'Alcanzaste el límite de mensajes manuales por hora desde el WhatsApp del comercio. Intenta más tarde.' }
    }

    const result = await this.gateway.send(sender.row.remoteSessionId, to, text, content.image)

    if (!result.ok) {
      if (NOT_SENT.has(result.reason)) release()

      return { success: false, code: result.reason, message: result.message }
    }

    return { success: true, code: null, message: 'Mensaje enviado.' }
  }

  /** Bulk campaign from the store's WhatsApp; the service sends it in the background. */
  async sendStoreCampaign (phones: string[], message: string, name?: string | null, received?: ReceivedImage | null): Promise<WhatsappCampaignOutcome> {
    const text = message.trim()
    const label = name?.trim().slice(0, 80) || undefined
    const unique = [...new Set(phones.map(phone => phone.trim()).filter(Boolean))]
    const rejected = (code: WhatsappCampaignOutcome['code'], reason: string): WhatsappCampaignOutcome =>
      ({ success: false, code, message: reason, campaignId: null, totalContacts: unique.length, queued: 0 })

    if (unique.length === 0 || unique.length > MAX_WHATSAPP_CAMPAIGN_CONTACTS || unique.some(phone => phone.length > 32)) {
      return rejected('INVALID_INPUT', `La campaña necesita entre 1 y ${MAX_WHATSAPP_CAMPAIGN_CONTACTS} números.`)
    }
    const content = validateOutgoingContent(text, MAX_WHATSAPP_MESSAGE_LENGTH, received)

    if (!content.ok) return rejected('INVALID_INPUT', content.message)
    const sender = await this.storeSenderForManualSend()

    if (!sender.row) return rejected('SENDER_NOT_AVAILABLE', sender.message)
    if (!sender.ready) return rejected('SENDER_NOT_AVAILABLE', 'El WhatsApp del comercio no está conectado.')
    const release = this.limits.campaign(this.access.idStore)

    if (!release) {
      return rejected('RATE_LIMITED', 'Alcanzaste el límite de campañas por hora desde el WhatsApp del comercio. Intenta más tarde.')
    }

    const result = await this.gateway.sendCampaign(sender.row.remoteSessionId, unique, text, label, content.image)

    if (!result.ok) {
      if (NOT_SENT.has(result.reason)) release()

      return rejected(result.reason, result.message)
    }
    LogInfo(`[whatsapp] campaña ${result.campaignId} creada por ${this.access.userId} en ${this.access.idStore} (${result.queued}/${result.totalContacts} números)`)

    return {
      success: true,
      code: null,
      message: result.queued < result.totalContacts
        ? `Campaña creada: se enviarán ${result.queued} de ${result.totalContacts} números en esta ejecución.`
        : `Campaña creada: ${result.queued} números en cola.`,
      campaignId: result.campaignId,
      totalContacts: result.totalContacts,
      queued: result.queued
    }
  }

  /**
   * Resolves the sender for an outgoing message, re-checking authorization
   * and readiness right before sending.
   */
  async resolveSender (scope: WhatsappSessionScope): Promise<{ row: SequelizeWhatsappSessionModel | null, ready: boolean }> {
    const where = scope === WhatsappSessionScope.USER
      ? { idStore: this.access.idStore, scope, ownerUserId: this.access.userId }
      : { idStore: this.access.idStore, scope }
    const row = await this.model.findOne({ where })

    if (!row || !this.canUse(row)) return { row: null, ready: false }

    const state = await this.gateway.status(row.remoteSessionId)

    await this.refresh(row, state)

    return { row, ready: state.status === 'ready' }
  }
}
