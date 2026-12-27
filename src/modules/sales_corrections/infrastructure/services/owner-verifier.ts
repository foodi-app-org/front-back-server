import { securityAudit } from '@modules/auth/infrastructure/services/security-audit.service'
import { clearLoginAttempts, LOGIN_EMAIL_LIMIT } from '@modules/auth/infrastructure/services/access-locks'
import { resolveMembership } from '@shared/infrastructure/authorization/access-resolver'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { authRateLimiter } from '@shared/infrastructure/security/rate-limiter'

import type { OwnerVerifier } from '../../domain/correction-work'
import { CorrectionError, ensure } from '../../domain/sale-correction'

const DENIED = 'El correo o la clave no corresponden al propietario de este comercio. Si entras con Google, crea primero una clave en tu perfil'

/** Intentos por persona y comercio: se agotan antes que los de la cuenta del propietario. */
export const CORRECTION_OWNER_LIMIT = { name: 'correction:owner', limit: 5, windowMs: 15 * 60_000 } as const

const ownerEmail = async (storeId: string): Promise<string | null> => {
  const store = await models.Store.schema('public').findOne({ attributes: ['id'], where: { idStore: storeId }, raw: true }) as unknown as { id: string | null } | null

  if (!store?.id) return null
  const user = await models.User.schema('public').findOne({ attributes: ['email'], where: { id: store.id }, raw: true }) as unknown as { email: string | null } | null

  return user?.email?.trim().toLowerCase() || null
}

/**
 * Confirma que quien autoriza es el propietario, pidiéndole la clave aunque ya tenga la sesión abierta. Primero gasta los
 * intentos de quien pregunta; los del inicio de sesión del propietario solo si el correo es el suyo: desde aquí no se puede
 * adivinar su clave ni bloquear cuentas ajenas. El mismo mensaje para todo lo que falle, y cada fallo queda en auditoría.
 */
export const verifyOwnerPassword: OwnerVerifier = async ({ login, password, storeId, sessionUserId }) => {
  ensure(typeof password === 'string' && password.length > 0 && password.length <= 200, 'CORRECTION_PASSWORD_REQUIRED', 'Escribe la clave del propietario')
  const own = `${CORRECTION_OWNER_LIMIT.name}:${storeId}:${sessionUserId}`
  const consume = async (key: string, { limit, windowMs }: { limit: number, windowMs: number }): Promise<void> => {
    const attempt = await authRateLimiter.consume(key, limit, windowMs)

    if (attempt.allowed) return
    await securityAudit.record({ type: 'SALE_CORRECTION_OWNER_LOCKED', actorId: sessionUserId, idStore: storeId })
    throw new CorrectionError('CORRECTION_OWNER_LOCKED', `Demasiados intentos. Espera ${Math.max(1, Math.ceil(attempt.retryAfterSeconds / 60))} min y vuelve a intentarlo`)
  }

  await consume(own, CORRECTION_OWNER_LIMIT)
  const deny = async (): Promise<never> => {
    await securityAudit.record({ type: 'SALE_CORRECTION_OWNER_DENIED', actorId: sessionUserId, idStore: storeId })
    throw new CorrectionError('CORRECTION_OWNER_DENIED', DENIED)
  }
  const owner = await ownerEmail(storeId)
  const email = (login ?? ((await models.User.schema('public').findOne({ attributes: ['email'], where: { id: sessionUserId }, raw: true })) as unknown as { email: string | null } | null)?.email ?? '').trim().toLowerCase()

  if (!owner || email !== owner) return await deny()
  await consume(`${LOGIN_EMAIL_LIMIT.name}:${owner}`, LOGIN_EMAIL_LIMIT)
  const { AuthServices } = await import('@modules/auth/infrastructure/services')
  // Una falla del sistema no es una clave errada: no se le dice al propietario que se equivocó ni queda como intento fallido.
  const account = await AuthServices.loginUser.execute(owner, password).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('Invalid credentials')) return null
    throw new CorrectionError('CORRECTION_OWNER_UNAVAILABLE', 'No pudimos comprobar la clave en este momento. Vuelve a intentarlo')
  })
  const userId = account?.user.id ? String(account.user.id) : null
  const membership = userId ? await resolveMembership(userId, storeId) : null

  if (!userId || !membership?.isOwner) return await deny()
  await Promise.all([clearLoginAttempts(owner), authRateLimiter.clear([own])])

  return userId
}
