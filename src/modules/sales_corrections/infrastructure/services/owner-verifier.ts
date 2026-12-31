import { clearLoginAttempts, LOGIN_EMAIL_LIMIT } from '@modules/auth/infrastructure/services/access-locks'
import { identityProofs } from '@modules/auth/infrastructure/services/identity-proof.service'
import { securityAudit } from '@modules/auth/infrastructure/services/security-audit.service'
import { resolveMembership } from '@shared/infrastructure/authorization/access-resolver'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { authRateLimiter } from '@shared/infrastructure/security/rate-limiter'

import type { OwnerVerifier } from '../../domain/correction-work'
import { CorrectionError, ensure } from '../../domain/sale-correction'

const DENIED = 'El correo o la clave no corresponden al propietario de este comercio. Si entras con Google, autoriza con Google desde tu sesión o crea una clave en Configuración → Mi perfil'

/** Intentos por persona y comercio: se agotan antes que los de la cuenta del propietario. */
export const CORRECTION_OWNER_LIMIT = { name: 'correction:owner', limit: 5, windowMs: 15 * 60_000 } as const
/**
 * Intentos del propietario desde su propia sesión, sumando sus comercios. Aparte de los del inicio de sesión: esos los
 * puede agotar cualquiera que sepa su correo, y con contraseña no tiene otra forma de autorizar.
 */
export const CORRECTION_SELF_LIMIT = { ...LOGIN_EMAIL_LIMIT, name: 'correction:self' } as const

const ownerAccount = async (storeId: string): Promise<{ id: string, email: string } | null> => {
  const store = await models.Store.schema('public').findOne({ attributes: ['id'], where: { idStore: storeId }, raw: true }) as unknown as { id: string | null } | null

  if (!store?.id) return null
  const user = await models.User.schema('public').findOne({ attributes: ['email'], where: { id: store.id }, raw: true }) as unknown as { email: string | null } | null
  const email = user?.email?.trim().toLowerCase()

  return email ? { id: String(store.id), email } : null
}

/**
 * Confirma que quien autoriza es el propietario, pidiéndole la clave aunque ya tenga la sesión abierta. Primero gasta los
 * intentos de quien pregunta. Si el correo es el del propietario, gasta además los de su inicio de sesión, o los propios de
 * esta pantalla cuando pregunta desde su sesión: desde aquí no se puede adivinar su clave ni bloquear cuentas ajenas. El mismo mensaje para todo lo que falle, y cada fallo queda en auditoría.
 */
export const verifyOwnerPassword = async ({ login, password, storeId, sessionUserId }: Omit<Parameters<OwnerVerifier>[0], 'identityProof' | 'resource'>): Promise<string> => {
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
  const account = await ownerAccount(storeId)
  const owner = account?.email
  const email = (login ?? ((await models.User.schema('public').findOne({ attributes: ['email'], where: { id: sessionUserId }, raw: true })) as unknown as { email: string | null } | null)?.email ?? '').trim().toLowerCase()

  if (!account || !owner || email !== owner) return await deny()
  const self = `${CORRECTION_SELF_LIMIT.name}:${account.id}`

  if (account.id === sessionUserId) await consume(self, CORRECTION_SELF_LIMIT)
  else await consume(`${LOGIN_EMAIL_LIMIT.name}:${owner}`, LOGIN_EMAIL_LIMIT)
  const { AuthServices } = await import('@modules/auth/infrastructure/services')
  // Una falla del sistema no es una clave errada: no se le dice al propietario que se equivocó ni queda como intento fallido.
  const signedIn = await AuthServices.loginUser.execute(owner, password).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('Invalid credentials')) return null
    throw new CorrectionError('CORRECTION_OWNER_UNAVAILABLE', 'No pudimos comprobar la clave en este momento. Vuelve a intentarlo')
  })
  const userId = signedIn?.user.id ? String(signedIn.user.id) : null
  const membership = userId ? await resolveMembership(userId, storeId) : null

  if (!userId || !membership?.isOwner) return await deny()
  await Promise.all([clearLoginAttempts(owner), authRateLimiter.clear([own, self])])

  return userId
}

/**
 * Confirmación con Google: la hizo el propietario desde su propia sesión, para esta corrección y con esta huella. No gasta
 * intentos de clave: la prueba es aleatoria y de un solo uso.
 */
const verifyOwnerProof = async ({ identityProof, resource, storeId, sessionUserId }: Parameters<OwnerVerifier>[0]): Promise<string> => {
  const confirmed = identityProofs.consume(identityProof, { userId: sessionUserId, action: 'APPROVE_CORRECTION', resource, storeId })

  if (!confirmed || !(await resolveMembership(sessionUserId, storeId))?.isOwner) {
    await securityAudit.record({ type: 'SALE_CORRECTION_OWNER_DENIED', actorId: sessionUserId, idStore: storeId, metadata: { channel: 'GOOGLE' } })
    throw new CorrectionError('CORRECTION_PROOF_INVALID', 'La confirmación con Google venció o ya se usó. Confirma otra vez')
  }

  return sessionUserId
}

export const verifyOwner: OwnerVerifier = async credentials => credentials.identityProof
  ? { userId: await verifyOwnerProof(credentials), method: 'GOOGLE' }
  : { userId: await verifyOwnerPassword(credentials), method: 'PASSWORD' }
