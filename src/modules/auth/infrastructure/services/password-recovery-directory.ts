import type { Transaction } from 'sequelize'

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
  RecoveryRelation,
  RecoverySendOutcome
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
const storeNameOf = async (idStore: string, transaction?: Transaction): Promise<string> => {
  const store = await models.Store.schema('public').findOne({
    attributes: ['storeName'], where: { idStore }, raw: true, transaction
  }).catch(() => null) as { storeName: string } | null

  return store?.storeName ?? 'tu comercio'
}
const employeeOf = async (idStore: string, eId: string, transaction?: Transaction): Promise<EmployeeRow | null> => {
  if (!isValidStoreId(idStore)) return null

  return await SequelizeEmployeeModel.schema(getTenantName(idStore)).findOne({
    attributes: ['ePhone', 'status', 'eState'],
    where: { eId, idStore },
    raw: true,
    transaction,
    // Redeeming a code: a change of the number or the state in progress is waited for, not missed.
    lock: transaction?.LOCK.SHARE
  }).catch(() => null) as EmployeeRow | null
}

/**
 * Reads the WhatsApp numbers the stores saved when inviting a person
 * (membership index for accounts that accepted, pending-invitation index for
 * those that did not).
 *
 * Whoever owns a store has none, with any number: the code leaves from a
 * store's WhatsApp and stays there as a sent message, so an employee holding
 * that phone (or another store that invited the owner) could read it and take
 * the whole account. Owners use Google or the e-mail link.
 *
 * `idStore` narrows the employee relations to one store.
 */
export const readRecoveryCandidates = async (
  { userId, email, idStore: onlyStore }: { userId: string, email: string, idStore?: string },
  transaction?: Transaction
): Promise<RecoveryCandidate[]> => {
  const result: RecoveryCandidate[] = []
  const push = (idStore: string, storeName: string, phone: unknown, relation: RecoveryRelation): void => {
    const normalized = normalizeRecoveryPhone(phone)

    if (normalized) result.push({ idStore, storeName, phone: normalized, relation })
  }
  const inStore = onlyStore ? { idStore: onlyStore } : {}
  // A failed lookup counts as owning one: unknown is never "not an owner".
  const ownsStore = await models.Store.schema('public').findOne({
    attributes: ['idStore'], where: { id: userId }, raw: true, transaction
  }).then(store => store !== null, (error: unknown) => {
    // Only the error name: the message may carry the query values.
    console.error('[PasswordRecovery] owned stores lookup failed:', error instanceof Error ? error.name : 'unknown')

    return true
  })
  // Employees who accepted (any status: suspended/removed must be explained).
  const memberships = await SequelizeStoreMembershipModel.schema('public').findAll({
    attributes: ['idStore', 'eId'], where: { userId, ...inStore }, raw: true, transaction
  }).catch(() => []) as Array<{ idStore: string, eId: string }>
  // Invited, not yet activated.
  const invitations = await SequelizePendingInvitationModel.schema('public').findAll({
    attributes: ['idStore', 'eId'], where: { email, ...inStore }, raw: true, transaction
  }).catch(() => []) as Array<{ idStore: string, eId: string }>

  // After the lookups, not before: an owner must not answer faster than an unknown e-mail.
  if (ownsStore) return result

  const seen = new Set<string>()

  for (const { idStore, eId } of [...memberships, ...invitations]) {
    const key = `${idStore}:${eId}`

    if (seen.has(key)) continue
    seen.add(key)
    const employee = await employeeOf(idStore, eId, transaction)

    if (!employee?.ePhone) continue
    push(idStore, await storeNameOf(idStore, transaction), employee.ePhone, relationOf(employee))
  }

  return result
}

export class SequelizeRecoveryDirectory implements RecoveryDirectoryPort {
  constructor (
    private readonly gateway: () => WhatsappGatewayPort,
    private readonly limiter: Pick<RateLimiter, 'consume'> = authRateLimiter
  ) {}

  async candidates (input: { userId: string, email: string }): Promise<RecoveryCandidate[]> {
    return await readRecoveryCandidates(input)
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
