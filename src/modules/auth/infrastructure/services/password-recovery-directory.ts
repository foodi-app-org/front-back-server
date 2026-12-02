import { isValidStoreId } from '../../../../shared/infrastructure/authorization/access-resolver'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { authRateLimiter, type RateLimiter } from '../../../../shared/infrastructure/security/rate-limiter'
import { getTenantName } from '../../../../shared/utils/tenant.utils'
import {
  EmployeeStatus,
  SequelizeEmployeeModel
} from '../../../employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizePendingInvitationModel } from '../../../employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model'
import { SequelizeStoreMembershipModel } from '../../../employees/infrastructure/db/sequelize/models/sequelize-store-membership.model'
import type { WhatsappGatewayPort } from '../../../whatsapp_sessions/domain/whatsapp-gateway.port'
import {
  SequelizeWhatsappSessionModel,
  WhatsappSessionScope
} from '../../../whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import { normalizeRecoveryPhone } from '../../application/use-cases/whatsapp-password-recovery.use-case'
import type {
  RecoveryCandidate,
  RecoveryDirectoryPort,
  RecoverySendOutcome,
  RecoveryRelation
} from '../../domain/repositories/password-recovery.repository'

/**
 * Codes sent from one store's number per hour (recovery + QR access), so a
 * burst of requests cannot get the store's WhatsApp flagged. Own counter: it
 * is not shared with the invitation limits (same order of magnitude).
 */
export const SENDER_LIMIT_PER_HOUR = 15
const HOUR_MS = 60 * 60 * 1000

interface EmployeeRow { ePhone: string | null, status: string, eState: number }

const relationOf = (employee: EmployeeRow): RecoveryRelation => {
  if (Number(employee.eState) !== 1) return 'REVOKED'
  switch (employee.status) {
    case EmployeeStatus.ACTIVE: return 'ACTIVE'
    case EmployeeStatus.INVITED: return 'INVITED'
    case EmployeeStatus.SUSPENDED: return 'SUSPENDED'
    default: return 'REVOKED'
  }
}

/**
 * Reads the numbers registered for a person:
 * - owner: only the profile phone (users.uPhoNum, edited by the owner
 *   themselves). Never the store phone: anyone with settings permission can
 *   change it, and it is often the shop's shared line;
 * - employee: the WhatsApp number the store saved when inviting them
 *   (membership index for accounts that accepted, pending-invitation
 *   index for those that did not).
 */
export class SequelizeRecoveryDirectory implements RecoveryDirectoryPort {
  constructor (
    private readonly gateway: () => WhatsappGatewayPort,
    private readonly limiter: Pick<RateLimiter, 'consume'> = authRateLimiter
  ) {}

  private async storeName (idStore: string): Promise<string> {
    const store = await models.Store.schema('public').findOne({
      attributes: ['storeName'], where: { idStore }, raw: true
    }).catch(() => null) as { storeName: string } | null
    return store?.storeName ?? 'tu comercio'
  }

  private async employee (idStore: string, eId: string): Promise<EmployeeRow | null> {
    if (!isValidStoreId(idStore)) return null
    return await SequelizeEmployeeModel.schema(getTenantName(idStore)).findOne({
      attributes: ['ePhone', 'status', 'eState'],
      where: { eId, idStore },
      raw: true
    }).catch(() => null) as EmployeeRow | null
  }

  async candidates ({ userId, email }: { userId: string, email: string }): Promise<RecoveryCandidate[]> {
    const result: RecoveryCandidate[] = []
    const push = (idStore: string, storeName: string, phone: unknown, relation: RecoveryRelation): void => {
      const normalized = normalizeRecoveryPhone(phone)
      if (normalized) result.push({ idStore, storeName, phone: normalized, relation })
    }

    // Owner.
    const owned = await models.Store.schema('public').findAll({
      attributes: ['idStore', 'storeName'], where: { id: userId }, raw: true
    }).catch(() => []) as Array<{ idStore: string, storeName: string }>
    if (owned.length > 0) {
      const user = await models.User.schema('public').findOne({
        attributes: ['uPhoNum'], where: { id: userId }, raw: true
      }).catch(() => null) as { uPhoNum?: string | null } | null
      for (const store of owned) {
        if (!isValidStoreId(store.idStore)) continue
        push(store.idStore, store.storeName, user?.uPhoNum, 'OWNER')
      }
    }

    // Employees who accepted (any status: suspended/removed must be explained).
    const memberships = await SequelizeStoreMembershipModel.schema('public').findAll({
      attributes: ['idStore', 'eId'], where: { userId }, raw: true
    }).catch(() => []) as Array<{ idStore: string, eId: string }>

    // Invited, not yet activated.
    const invitations = await SequelizePendingInvitationModel.schema('public').findAll({
      attributes: ['idStore', 'eId'], where: { email }, raw: true
    }).catch(() => []) as Array<{ idStore: string, eId: string }>

    const seen = new Set<string>()
    for (const { idStore, eId } of [...memberships, ...invitations]) {
      const key = `${idStore}:${eId}`
      if (seen.has(key) || owned.some(store => store.idStore === idStore)) continue
      seen.add(key)
      const employee = await this.employee(idStore, eId)
      if (!employee?.ePhone) continue
      push(idStore, await this.storeName(idStore), employee.ePhone, relationOf(employee))
    }

    return result
  }

  async send (idStore: string, phone: string, text: string): Promise<RecoverySendOutcome> {
    if (!isValidStoreId(idStore)) return 'NO_SENDER'

    const row = await SequelizeWhatsappSessionModel.schema(getTenantName(idStore)).findOne({
      attributes: ['remoteSessionId'],
      where: { idStore, scope: WhatsappSessionScope.STORE },
      raw: true
    }).catch(() => null) as { remoteSessionId: string } | null
    if (!row) return 'NO_SENDER'

    const gateway = this.gateway()
    const state = await gateway.status(row.remoteSessionId).catch(() => null)
    if (state?.status !== 'ready') return 'NO_SENDER'

    // Only real sends count against the store's quota.
    const quota = await this.limiter.consume(`whatsapp-sender:${idStore}`, SENDER_LIMIT_PER_HOUR, HOUR_MS)
    if (!quota.allowed) return 'RATE_LIMITED'

    const sent = await gateway.send(row.remoteSessionId, phone, text).catch(() => null)
    if (sent?.ok) return 'SENT'
    return sent && sent.reason === 'SESSION_NOT_READY' ? 'NO_SENDER' : 'FAILED'
  }
}
