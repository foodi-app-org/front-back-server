import { createHash } from 'node:crypto'

import { GraphQLError } from 'graphql'

import type { StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { hasPermission } from '../../../shared/infrastructure/authorization/permission-catalog'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import type { RemoteSessionState, WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'
import {
  SequelizeWhatsappSessionModel,
  WhatsappSessionScope
} from '../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'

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
}

const forbidden = (message = 'No tienes acceso a esta sesión de WhatsApp.'): never => {
  throw new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })
}

/**
 * Deterministic, opaque id for the microservice. Never exposes the tenant or
 * the user, and the same owner always maps to the same LocalAuth folder.
 */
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
    private readonly gateway: WhatsappGatewayPort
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

  private async refresh (row: SequelizeWhatsappSessionModel, state?: RemoteSessionState): Promise<WhatsappSessionView> {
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
      lastStatusAt: row.lastStatusAt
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

    await this.gateway.logout(row.remoteSessionId)
    await row.update({ status: 'disconnected', lastStatusAt: new Date() })
    return await this.refresh(row, { status: 'disconnected', qr: null, phone: row.phone })
  }

  async reconnect (id: string): Promise<WhatsappSessionView> {
    const row = await this.findOwned(id)
    if (!this.canManage(row)) return forbidden()

    const state = await this.gateway.start(row.remoteSessionId)
    return await this.refresh(row, state)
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
