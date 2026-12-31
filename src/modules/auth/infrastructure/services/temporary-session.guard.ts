import type { TemporarySessionRecord } from '../../domain/repositories/temporary-session.repository'
import { SequelizeTemporarySessionRepository } from '../repositories/sequelize-temporary-session.repository'

/**
 * Validates temporary-session tokens on every request against the store:
 * revocation is immediate (cache of 2 s, cleared on revoke in-process).
 */
const CACHE_MS = 2_000
const cache = new Map<string, { at: number, record: TemporarySessionRecord | null }>()
const repository = new SequelizeTemporarySessionRepository()

export const forgetTemporarySession = (id: string): void => {
  cache.delete(id)
}

export type TemporarySessionCheck =
  | { ok: true, session: TemporarySessionRecord }
  | { ok: false, reason: 'NOT_FOUND' | 'REVOKED' | 'EXPIRED' | 'MISMATCH' }

export const checkTemporarySession = async (
  claims: { sid?: unknown, sub?: unknown, tid?: unknown },
  now: Date = new Date()
): Promise<TemporarySessionCheck> => {
  const id = typeof claims.sid === 'string' ? claims.sid : ''

  if (!id) return { ok: false, reason: 'NOT_FOUND' }

  const cached = cache.get(id)
  let record = cached && now.getTime() - cached.at < CACHE_MS ? cached.record : undefined

  if (record === undefined) {
    record = await repository.findById(id)
    cache.set(id, { at: now.getTime(), record })
    if (cache.size > 10_000) cache.clear()
  }

  if (!record) return { ok: false, reason: 'NOT_FOUND' }
  if (record.userId !== claims.sub || record.idStore !== claims.tid) return { ok: false, reason: 'MISMATCH' }
  if (record.revokedAt) return { ok: false, reason: 'REVOKED' }
  if (record.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'EXPIRED' }

  return { ok: true, session: record }
}

/**
 * Account-level operations a temporary store session may still call.
 * Everything else that is account-scoped (identity, store creation,
 * store switching) is denied.
 */
export const TEMPORARY_SESSION_ACCOUNT_ALLOWLIST = new Set([
  'myAccessStatus',
  'requestPasswordSetupLink'
])

export const TEMPORARY_SESSION_DENYLIST = new Set([
  'myStores',
  'myPendingInvitations',
  'myPendingInvitationsPage',
  'acceptMyInvitation',
  'transferStoreOwnership',
  'newRegisterStore',
  'newRegisterDeviceUser'
])
