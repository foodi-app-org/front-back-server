import { createPublicKey } from 'node:crypto'
import { Request, Response } from 'express'
import jwt from 'jsonwebtoken'

import { listUserStores, resolveMembership } from '../../../../../shared/infrastructure/authorization/access-resolver'
import { isEmailConfigured } from '../../../../../shared/infrastructure/mail/email-sender.factory'
import { DevicePairingError } from '../../../../device_pairing/domain/device-pairing'
import { deviceOriginOf } from '../../../../device_pairing/interfaces/http/device-origin'
import { announceEmployeeEntry, devicePairing } from '../../../../device_pairing/main/device-pairing.factory'
import { InvitationAcceptanceService } from '../../../../employees/application/invitation-acceptance.service'
import { LicensingError } from '../../../../licensing/domain/license'
import { LicensingServices } from '../../../../licensing/main/licensing.factory'
import { StoreServicesPublic } from '../../../../store/infrastructure/services'
import { AccountLinkError } from '../../../application/use-cases/account-link.use-case'
import {
 assertPasswordPolicy,InvalidResetTokenError, PasswordPolicyError
} from '../../../application/use-cases/password-reset.use-case'
import { issueRefreshTokenForLogin, RefreshTokenError } from '../../../application/use-cases/refresh-token.use-case'
import { isIdentityProofAction } from '../../../domain/identity-proof'
import { GoogleVerificationError } from '../../../domain/interfaces/google-id-token-verifier.interface'
import { SequelizeUserSecurityRepository } from '../../../infrastructure/repositories/sequelize-user-security.repository'
import {
 AuthCollaborators, AuthServices, passwordRecoveryOptions
} from '../../../infrastructure/services'
import {
 clearAccessLocks, clearLoginAttempts, LOGIN_EMAIL_LIMIT
} from '../../../infrastructure/services/access-locks'
import { currentAuthVersion, tokenAuthVersion } from '../../../infrastructure/services/auth-version.service'
import { desktopHandoff } from '../../../infrastructure/services/desktop-handoff.service'
import { BcryptEncrypterService } from '../../../infrastructure/services/encrypter.service'
import { identityBroker, IdentityBrokerUnavailableError } from '../../../infrastructure/services/identity-broker.service'
import { identityProofs } from '../../../infrastructure/services/identity-proof.service'
import {
  clearRefreshCookie,
  REFRESH_COOKIE_NAME,
  setRefreshCookie
} from '../cookies/refresh-token.cookie'

const PASSWORD_REQUIRED = 'Tu cuenta ya tiene contraseña: confirma con ella. Si la olvidaste, cámbiala en Configuración → Mi perfil.'

class BrokerAssertionError extends Error {}
class BrokerConfigurationError extends Error {}

const verifyBrokerIdentity = (
  assertion: string,
  input: { transactionId: string, installationId: string, nonce: string }
): { subject: string, email: string, emailVerified: true, name: string, picture: null } => {
  const rawKey = process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY?.trim()

  if (!rawKey) {throw new BrokerConfigurationError('La clave de verificación del servicio de identidad no está configurada.')}
  let publicKey: ReturnType<typeof createPublicKey>
  let issuer: string

  try {
    const encodedKey = rawKey.includes('BEGIN PUBLIC KEY')
      ? rawKey.replaceAll('\\n', '\n')
      : Buffer.from(rawKey, 'base64').toString('utf8')

    publicKey = createPublicKey(encodedKey)
    issuer = new URL(process.env.AUTH_BROKER_URL || 'https://auth-broker-service.vercel.app').origin
  } catch {
    throw new BrokerConfigurationError('La configuración de verificación del servicio de identidad no es válida.')
  }
  let claims: jwt.JwtPayload

  try {
    claims = jwt.verify(assertion, publicKey, {
      algorithms: ['RS256'], issuer, audience: input.installationId, clockTolerance: 5
    }) as jwt.JwtPayload
  } catch {
    throw new BrokerAssertionError('La credencial de identidad no es válida o venció.')
  }
  const subject = typeof claims.sub === 'string' ? claims.sub : ''
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
  const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : email

  if (!subject || !email || claims.email_verified !== true || claims.transaction_id !== input.transactionId || claims.nonce !== input.nonce) {
    throw new BrokerAssertionError('La credencial de identidad no corresponde a esta operación.')
  }

  return { subject, email, emailVerified: true, name, picture: null }
}
/**
 * Reads the refresh token from the HttpOnly cookie, falling back to the body
 * only for non-browser clients (e.g. native apps) that cannot use cookies.
 */
const readRefreshToken = (req: Request): string | null => {
  const fromCookie = (req as Request & { cookies?: Record<string, string> }).cookies?.[REFRESH_COOKIE_NAME]

  if (fromCookie) { return fromCookie }
  const fromBody = (req.body as { refreshToken?: string } | undefined)?.refreshToken

  return fromBody ?? null
}
const invitationAcceptance = new InvitationAcceptanceService(
  new BcryptEncrypterService(), () => new Date(), new SequelizeUserSecurityRepository(), AuthCollaborators.audit
)
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded']

/**
 * Default (no ALLOW_DEV_LOGIN): only a local dev server (`npm run dev` or
 * NODE_ENV=development) answering a request from this same machine that did
 * not go through a proxy.
 */
export const isDevLoginAllowed = (
  req: Pick<Request, 'ip' | 'socket' | 'headers'>,
  env: NodeJS.ProcessEnv = process.env
): boolean => {
  if (env.NODE_ENV === 'production') return false
  if (env.ALLOW_DEV_LOGIN === 'true') return true
  if (env.ALLOW_DEV_LOGIN === 'false') return false

  const devServer = env.NODE_ENV === 'development' || env.npm_lifecycle_event === 'dev'
  const proxied = PROXY_HEADERS.some(header => req.headers?.[header] !== undefined)
  const ip = String(req.ip || req.socket?.remoteAddress || '')

  return devServer && !proxied && LOOPBACK.has(ip)
}

/**
 * Authenticates a REST call with the caller's access token, with the same
 * rules as GraphQL: valid signature, access (not refresh) token and current
 * auth version. Temporary (QR) sessions are store-bound and are rejected:
 * they must never link accounts or switch to another account.
 */
export const requireAccountSession = async (req: Request): Promise<string> => {
  const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim()

  if (!token) throw new AccountLinkError('NOT_LINKED', 'Debes iniciar sesión.', 401)

  let claims: { sub?: unknown, av?: unknown, sid?: unknown, type?: unknown }

  try {
    claims = AuthCollaborators.tokenService.verify(token)
  } catch {
    throw new AccountLinkError('NOT_LINKED', 'Sesión inválida o vencida.', 401)
  }

  const userId = typeof claims?.sub === 'string' ? claims.sub : ''

  if (!userId || claims.type === 'refresh') throw new AccountLinkError('NOT_LINKED', 'Sesión inválida.', 401)
  if (claims.sid !== undefined) {
    throw new AccountLinkError('NOT_LINKED', 'Las sesiones temporales no pueden vincular ni cambiar de cuenta.', 403)
  }
  if (tokenAuthVersion(claims) !== await currentAuthVersion(userId)) {
    throw new AccountLinkError('NOT_LINKED', 'Tu sesión fue cerrada. Inicia sesión de nuevo.', 401)
  }

  return userId
}

/** Binds account actions to the stable refresh-token family, which survives rotation. */
const requireSessionFamily = (req: Request, userId: string): string => {
  const refreshToken = readRefreshToken(req)

  if (!refreshToken) throw new AccountLinkError('NOT_LINKED', 'No se pudo identificar la sesión. Inicia sesión nuevamente.', 401)
  try {
    const claims = AuthCollaborators.tokenService.verifyRefresh<{ sub?: string, familyId?: string }>(refreshToken)

    if (claims.sub !== userId || typeof claims.familyId !== 'string' || !claims.familyId) {
      throw new Error('Refresh token session mismatch')
    }

    return claims.familyId
  } catch {
    throw new AccountLinkError('NOT_LINKED', 'La sesión cambió. Inicia nuevamente la operación.', 401)
  }
}

export const sendLinkError = (res: Response, error: unknown): void => {
  if (error instanceof AccountLinkError) {
    res.status(error.status).json({ success: false, code: error.code, error: error.message })

    return
  }
  if (error instanceof GoogleVerificationError) {
    res.status(error.code === 'GOOGLE_NOT_CONFIGURED' ? 503 : 401).json({ success: false, code: error.code, error: error.message })

    return
  }
  res.status(400).json({ success: false, error: 'No fue posible completar la operación.' })
}

export class AuthController {
  /** GET /api/auth/links → accounts linked to the caller and their stores. */
  listLinks = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)

      res.status(200).json({ success: true, data: await AuthServices.accountLinks.list(userId) })
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /** POST /api/auth/links/google { idToken } → proves the other account with Google. */
  linkWithGoogle = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)
      const { idToken } = (req.body ?? {}) as Record<string, unknown>

      if (typeof idToken !== 'string' || !idToken) {
        res.status(400).json({ success: false, error: 'Credencial de Google requerida.' })

        return
      }
      const linked = await AuthServices.accountLinks.linkWithGoogle(userId, idToken, req.ip ?? null)

      res.status(200).json({ success: true, data: linked })
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /** POST /api/auth/links/password { email, password } → proves the other account with its password. */
  linkWithPassword = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)
      const { email, password } = (req.body ?? {}) as Record<string, unknown>

      if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
        res.status(400).json({ success: false, error: 'Correo y contraseña son obligatorios.' })

        return
      }
      const linked = await AuthServices.accountLinks.linkWithPassword(userId, email, password, req.ip ?? null)

      res.status(200).json({ success: true, data: linked })
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /** POST /api/auth/links/unlink { userId } */
  unlinkAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)
      const other = String(((req.body ?? {}) as Record<string, unknown>).userId ?? '')

      res.status(200).json({ success: true, data: { removed: await AuthServices.accountLinks.unlink(userId, other, req.ip ?? null) } })
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /**
   * POST /api/auth/switch { userId, idStore? }
   * Continues as a linked account: revokes the caller's refresh token and
   * issues a regular session of the other account (its own permissions).
   */
  switchAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)
      const body = (req.body ?? {}) as Record<string, unknown>
      // Step-up: the target account must have been proven recently, or the
      // request carries a fresh proof of it (Google ID token or password).
      const other = await AuthServices.accountLinks.assertLinked(userId, String(body.userId ?? ''), {
        idToken: typeof body.idToken === 'string' ? body.idToken : null,
        password: typeof body.password === 'string' ? body.password : null
      })

      await this.respondWithSession(req, res, other, body.idStore, undefined, async () => {
        await AuthServices.accountLinks.assertLinked(userId, other.id)
        // Audit before revoking the initiating family. If audit fails, the
        // existing session remains usable and the new refresh is discarded.
        await AuthCollaborators.audit.record({
          type: 'ACCOUNT_SWITCHED',
          userId: other.id,
          actorId: userId,
          idStore: typeof body.idStore === 'string' ? body.idStore : null,
          ip: req.ip ?? null
        })
        await AuthServices.revokeToken.execute(readRefreshToken(req))
      })

      // Security e-mail to the account being entered (throttled, never blocks).
      void AuthServices.accountLinks.noticeSwitch(userId, other).catch(() => undefined)
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /**
   * POST /api/auth/handoff { idStore? }  (Bearer access token)
   * Issues a one-time, 60 s code so this signed-in browser can open the desktop app
   * (same backend) already authenticated. The code is the only thing that travels.
   */
  issueDesktopHandoff = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = await requireAccountSession(req)
      const body = (req.body ?? {}) as Record<string, unknown>
      const idStore = typeof body.idStore === 'string' && body.idStore ? body.idStore : null
      const issued = desktopHandoff.issue({ userId, idStore, authVersion: await currentAuthVersion(userId) })

      await AuthCollaborators.audit.record({ type: 'DESKTOP_HANDOFF_ISSUED', userId, idStore, ip: req.ip ?? null })
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ success: true, data: issued })
    } catch (error) {
      sendLinkError(res, error)
    }
  }

  /**
   * POST /api/auth/handoff/redeem { code }
   * Exchanges the code (single use) for a regular session, exactly like a login.
   * Every failure is the same generic 401: no hint about why a code was refused.
   */
  redeemDesktopHandoff = async (req: Request, res: Response): Promise<void> => {
    const refuse = (): void => {
      res.status(401).json({ success: false, code: 'HANDOFF_INVALID', error: 'El enlace de la aplicación venció. Inicia sesión de nuevo.' })
    }

    try {
      const entry = desktopHandoff.redeem((req.body as Record<string, unknown> | undefined)?.code)

      if (!entry) return refuse()

      // A password change or "sign out everywhere" since the code was issued voids it.
      if (entry.authVersion !== await currentAuthVersion(entry.userId)) return refuse()
      const account = await AuthCollaborators.accountRepository.findById(entry.userId)

      if (!account) return refuse()

      res.setHeader('Cache-Control', 'no-store')
      await this.respondWithSession(req, res, account, entry.idStore, entry.authVersion, async () => {
        await AuthCollaborators.audit.record({ type: 'DESKTOP_HANDOFF_REDEEMED', userId: account.id, idStore: entry.idStore, ip: req.ip ?? null })
      })
    } catch (error) {
      console.error('[auth] desktop handoff failed', error instanceof Error ? error.message : '')
      res.status(500).json({ success: false, error: 'No fue posible abrir la sesión en la aplicación.' })
    }
  }

  /**
   * POST /api/auth
   * Authenticates the user, sets the refresh token as an HttpOnly cookie and
   * returns the access token in the JSON body. The refresh token is NOT part
   * of the JSON response anymore.
   */
  /**
   * Builds the session response shared by every login method: resolves the
   * stores the user can open (owner or ACTIVE employee), honours the
   * preferred store when the user belongs to it, and issues the access token
   * (with the current auth version) plus the refresh token cookie.
   */
  private respondWithSession = async (
    req: Request,
    res: Response,
    user: { id?: unknown, email?: unknown, name?: unknown },
    preferredStore: unknown,
    authVersion?: number,
    beforeRespond?: () => Promise<void>
  ): Promise<void> => {
    const userId = user?.id ? String(user.id) : ''

    if (!userId) throw new Error('Login failed')

    const av = authVersion ?? (await AuthCollaborators.userSecurityRepository.get(userId)).authVersion
    const email = String(user?.email ?? '')
    const name = String(user?.name ?? '')
    const stores = await listUserStores(userId)
    const preferred = typeof preferredStore === 'string'
      ? stores.find(item => item.idStore === preferredStore)
      : undefined
    let store = await StoreServicesPublic.findByUserId.execute(userId)

    if (preferred) {
      store = await StoreServicesPublic.findById.execute(preferred.idStore)
    } else if (!store && stores.length > 0) {
      store = await StoreServicesPublic.findById.execute(stores[0].idStore)
    }

    // Stores that require paired devices: a network device must be paired before any session is issued.
    let pairedDeviceId: string | null = null

    if (store?.idStore) {
      try {
        pairedDeviceId = await devicePairing().admit(String(store.idStore), deviceOriginOf(req))
      } catch (error) {
        if (!(error instanceof DevicePairingError)) throw error
        await AuthCollaborators.audit.record({ type: 'DEVICE_ACCESS_DENIED', userId, idStore: String(store.idStore), ip: req.ip ?? null })
        res.status(403).json({ success: false, code: error.code, error: error.message })

        return
      }
    }

    const token = AuthCollaborators.tokenService.generate({ sub: userId, email, name, av })
    const issued = await issueRefreshTokenForLogin({
      refreshTokenRepository: AuthCollaborators.refreshTokenRepository,
      tokenService: AuthCollaborators.tokenService,
      userId,
      email,
      name,
      userAgent: req.headers['user-agent'] ?? null,
      authVersion: av
    })

    try {
      await beforeRespond?.()
    } catch (error) {
      // Do not leave an undisclosed target refresh token live if the switch
      // audit/revocation step fails before the response is sent.
      await AuthServices.revokeToken.execute(issued.refreshToken).catch(() => undefined)
      throw error
    }
    // Revoking the device ends this session; the device list shows who is on it. Linked to every
    // store this browser is paired with, not only the one signed into (the user may switch).
    // Supplementary: a failure must not undo the login.
    await devicePairing().linkSession(pairedDeviceId, { familyId: issued.familyId })
      .then(async () => { await devicePairing().linkBrowserSession(deviceOriginOf(req), issued.familyId) })
      .catch(error => { console.error('[device-pairing] link session:', error instanceof Error ? error.message : error) })
    setRefreshCookie(res, issued.refreshToken, issued.refreshExpiresInSeconds)
    // Real time: the store signed into hears it if this account is its employee (not awaited).
    // Remembered so the first operation there is not taken for a store switch.
    if (store?.idStore) {
      const landing = String(store.idStore)

      devicePairing().rememberStore(deviceOriginOf(req), userId, landing)
      void announceEmployeeEntry({
        idStore: landing,
        isOwner: stores.find(item => item.idStore === landing)?.isOwner ?? true,
        user: { id: userId, name: name || null, email: email || null },
        origin: deviceOriginOf(req),
        via: 'SIGN_IN'
      })
    }

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        // Only public profile fields: never the password hash.
        user: { id: userId, email, name },
        token,
        store,
        stores,
        // Hint only; the actual refresh token lives in the HttpOnly cookie.
        refreshExpiresInSeconds: issued.refreshExpiresInSeconds
      }
    })
  }

  private respondWithGoogleSession = async (
    req: Request,
    res: Response,
    login: Awaited<ReturnType<typeof AuthServices.googleLogin.execute>>,
    preferredStore: unknown
  ): Promise<void> => {
    await AuthServices.accountLinks.recordAuthentication(login.account.id)
    await this.respondWithSession(req, res, login.account, preferredStore, login.authVersion, async () => {
      // A verified login resets only the password attempts for this account.
      await clearLoginAttempts(login.account.email).catch(() => undefined)
    })
  }

  /**
   * POST /api/auth  (legacy)
   * Used to trust an email/id sent by the client (account takeover).
   * Disabled: use /google (verified ID token) or /password.
   */
  login = async (_req: Request, res: Response): Promise<void> => {
    res.status(410).json({
      success: false,
      error: 'Este método de inicio de sesión ya no está disponible. Actualiza la aplicación.'
    })
  }

  /**
   * POST /api/auth/google  { idToken, idStore? }
   * The ID token is verified server side (signature, aud, iss, exp,
   * email_verified); the identity is keyed by Google's stable `sub`.
   */
  loginWithGoogle = async (req: Request, res: Response): Promise<void> => {
    try {
      const { idToken, idStore } = (req.body ?? {}) as Record<string, unknown>

      if (typeof idToken !== 'string' || !idToken) {
        res.status(400).json({ success: false, error: 'Credencial de Google requerida.' })

        return
      }

      const result = await AuthServices.googleLogin.execute(idToken)

      await this.respondWithGoogleSession(req, res, result, idStore)
    } catch (error) {
      if (error instanceof GoogleVerificationError) {
        const status = error.code === 'GOOGLE_NOT_CONFIGURED' ? 503 : 401

        res.status(status).json({ success: false, code: error.code, error: error.message })

        return
      }
      res.status(401).json({ success: false, error: 'No fue posible iniciar sesión con Google.' })
    }
  }

  /** Starts a central OIDC transaction. The local server resolves invitee identity from its DB. */
  identityStart = async (req: Request, res: Response): Promise<void> => {
    if (process.env.AUTH_BROKER_ENABLED !== 'true') {
      res.status(503).json({ success: false, code: 'AUTH_BROKER_DISABLED', error: 'El inicio de sesión con Google está temporalmente deshabilitado.' })

      return
    }
    try {
      const body = (req.body ?? {}) as Record<string, unknown>
      const trustedLanOrigin = (req as Request & { posLanOrigin?: string }).posLanOrigin
      const returnOrigin = trustedLanOrigin ?? req.get('origin') ?? ''
      const callbackUrl = typeof body.callbackUrl === 'string' ? body.callbackUrl : undefined
      const callbackSecret = typeof body.callbackSecret === 'string' ? body.callbackSecret : undefined

      if (body.purpose === 'INVITATION') {
        if (typeof body.invitationToken !== 'string') {
          res.status(400).json({ success: false, error: 'El enlace de invitación no es válido.' })

          return
        }
        const identity = await invitationAcceptance.googleIdentityContext(body.invitationToken)

        res.status(201).json({ success: true, data: await identityBroker.start({
          purpose: 'INVITATION', ...identity, invitationToken: body.invitationToken,
          returnOrigin, callbackUrl, callbackSecret
        }) })

        return
      }
      if (body.purpose === 'ACCOUNT_SWITCH') {
        const actorUserId = await requireAccountSession(req)
        const sessionFamilyId = requireSessionFamily(req, actorUserId)
        const targetUserId = typeof body.targetUserId === 'string' ? body.targetUserId : ''

        if (!targetUserId || targetUserId === actorUserId) {
          res.status(400).json({ success: false, error: 'La cuenta de destino no es válida.' })

          return
        }
        // Verify the link exists before sending the user to Google. STEP_UP_REQUIRED
        // is expected here; other link errors must stop the flow.
        try {
          await AuthServices.accountLinks.assertLinked(actorUserId, targetUserId)
        } catch (error) {
          if (!(error instanceof AccountLinkError) || error.code !== 'STEP_UP_REQUIRED') throw error
        }
        res.status(201).json({ success: true, data: await identityBroker.start({
          purpose: 'ACCOUNT_SWITCH', actorUserId, sessionFamilyId, targetUserId,
          storeId: typeof body.idStore === 'string' ? body.idStore : null,
          returnOrigin, callbackUrl, callbackSecret
        }) })

        return
      }
      if (body.purpose === 'ACCOUNT_LINK') {
        const actorUserId = await requireAccountSession(req)
        const sessionFamilyId = requireSessionFamily(req, actorUserId)

        res.status(201).json({ success: true, data: await identityBroker.start({
          purpose: 'ACCOUNT_LINK', actorUserId, sessionFamilyId, returnOrigin, callbackUrl, callbackSecret
        }) })

        return
      }
      if (body.purpose === 'LICENSE_ENROLL') {
        // Free trial / plan activation from /setup: owner only, bound to the active store's billing installation.
        const actorUserId = await requireAccountSession(req)
        const sessionFamilyId = requireSessionFamily(req, actorUserId)
        const idStore = typeof body.idStore === 'string' ? body.idStore : ''
        const membership = await resolveMembership(actorUserId, idStore)

        if (!membership?.isOwner) {
          res.status(403).json({ success: false, error: 'Solo el propietario puede activar la suscripción del comercio.' })

          return
        }
        const license = LicensingServices.license

        if (!license.enabled) {
          res.status(409).json({ success: false, code: 'LICENSING_DISABLED', error: 'Las suscripciones no están configuradas en este equipo.' })

          return
        }
        res.status(201).json({ success: true, data: await identityBroker.start({
          purpose: 'LICENSE_ENROLL', actorUserId, sessionFamilyId, storeId: idStore,
          installationId: license.installationIdFor(idStore), returnOrigin, callbackUrl, callbackSecret
        }) })

        return
      }
      if (body.purpose === 'ACCOUNT_CONFIRM') {
        // Confirma la propia cuenta para una acción concreta. Autorizar una venta solo la confirma el propietario, desde su sesión.
        const actorUserId = await requireAccountSession(req)
        const sessionFamilyId = requireSessionFamily(req, actorUserId)
        const { action, idStore = null } = body
        const resource = action === 'PASSWORD' ? '' : body.resource

        if (!isIdentityProofAction(action) || typeof resource !== 'string' || resource.length > 200) {
          res.status(400).json({ success: false, error: 'La operación por confirmar no es válida.' })

          return
        }
        const storeId = action === 'APPROVE_CORRECTION' && typeof idStore === 'string' ? idStore : null

        if (action === 'APPROVE_CORRECTION' && !(storeId && (await resolveMembership(actorUserId, storeId))?.isOwner)) {
          res.status(403).json({ success: false, error: 'Solo el propietario puede autorizar esta corrección.' })

          return
        }
        if (!(await AuthServices.accountSecurity.acceptsGoogle(actorUserId, action))) {
          res.status(403).json({ success: false, code: 'PASSWORD_REQUIRED', error: PASSWORD_REQUIRED })

          return
        }
        res.status(201).json({ success: true, data: await identityBroker.start({
          purpose: 'ACCOUNT_CONFIRM', actorUserId, sessionFamilyId, storeId, confirmation: { action, resource },
          returnOrigin, callbackUrl, callbackSecret
        }) })

        return
      }
      if (body.purpose !== 'LOGIN') {
        res.status(400).json({ success: false, error: 'Tipo de autenticación no válido.' })

        return
      }
      res.status(201).json({ success: true, data: await identityBroker.start({ purpose: 'LOGIN', returnOrigin, callbackUrl, callbackSecret }) })
    } catch (error) {
      if (error instanceof AccountLinkError) {
        sendLinkError(res, error)

        return
      }
      if (error instanceof IdentityBrokerUnavailableError) {
        const status = error.message.includes('AUTH_BROKER_DISABLED') ? 503 : error.status

        res.status(status).json({ success: false, code: 'IDENTITY_BROKER_UNAVAILABLE', error: error.message })

        return
      }
      const errorCode = (error as { extensions?: { code?: string } })?.extensions?.code
      const status = errorCode === 'INVITATION_EXPIRED' ? 410 : errorCode ? 400 : 500

      // The code lets the client tell a dead invitation link from a transient failure.
      res.status(status).json({ success: false, ...(errorCode ? { code: errorCode } : {}), error: error instanceof Error ? error.message : 'No fue posible iniciar la autenticación.' })
    }
  }

  /** Consumes the browser-delivered OIDC result locally, then issues the normal POS session. */
  identityComplete = async (req: Request, res: Response): Promise<void> => {
    if (process.env.AUTH_BROKER_ENABLED !== 'true') {
      res.status(503).json({ success: false, code: 'AUTH_BROKER_DISABLED', error: 'El inicio de sesión con Google está temporalmente deshabilitado.' })

      return
    }
    try {
      const body = (req.body ?? {}) as Record<string, unknown>
      const transactionId = body.transactionId
      const assertion = body.assertion

      if (typeof assertion !== 'string' || !assertion || assertion.length > 8192) {
        res.status(400).json({ success: false, error: 'La credencial de Google no es válida.' })

        return
      }
      const pending = identityBroker.getPending(transactionId)

      if (!pending) {
        res.status(404).json({ success: false, error: 'La autenticación venció o ya fue utilizada.' })

        return
      }
      let expectedEmail = pending.expectedEmail

      if (pending.purpose === 'INVITATION') {
        if (!pending.invitationToken) {
          res.status(403).json({ success: false, code: 'INVITATION_INVALID', error: 'La invitación ya no está disponible.' })

          return
        }
        const latest = await invitationAcceptance.googleIdentityContext(pending.invitationToken)

        if (latest.storeId !== pending.storeId || latest.invitationRef !== pending.invitationRef) {
          res.status(403).json({ success: false, code: 'INVITATION_INVALID', error: 'La invitación ya no está disponible.' })

          return
        }
        expectedEmail = latest.expectedEmail
      }
      if (pending.purpose === 'ACCOUNT_SWITCH' || pending.purpose === 'ACCOUNT_LINK' || pending.purpose === 'LICENSE_ENROLL' || pending.purpose === 'ACCOUNT_CONFIRM') {
        const actorUserId = await requireAccountSession(req)
        const sessionFamilyId = requireSessionFamily(req, actorUserId)
        const invalidPurposeContext = pending.purpose === 'ACCOUNT_SWITCH' && !pending.targetUserId

        if (!pending.actorUserId || actorUserId !== pending.actorUserId || !pending.sessionFamilyId ||
            sessionFamilyId !== pending.sessionFamilyId || invalidPurposeContext) {
          res.status(403).json({ success: false, error: 'La sesión cambió. Inicia nuevamente la operación.' })

          return
        }
      }
      const verified = verifyBrokerIdentity(assertion, {
        transactionId: String(transactionId), installationId: pending.installationId, nonce: pending.oidcNonce
      })

      if (expectedEmail && verified.email.trim().toLowerCase() !== expectedEmail) {
        res.status(403).json({ success: false, code: 'INVITED_IDENTITY_MISMATCH', error: 'Inicia sesión con el correo al que se envió la invitación.' })

        return
      }
      // Consume synchronously only after token and invitation verification. A
      // concurrent/replayed request cannot pass this one-time local gate.
      const context = identityBroker.consume(transactionId)

      if (!context) {
        res.status(409).json({ success: false, error: 'El resultado de autenticación ya fue utilizado.' })

        return
      }
      if (context.purpose === 'LICENSE_ENROLL') {
        const membership = context.actorUserId && context.storeId ? await resolveMembership(context.actorUserId, context.storeId) : null

        if (!membership?.isOwner || !context.storeId) {
          res.status(403).json({ success: false, error: 'Solo el propietario puede activar la suscripción del comercio.' })

          return
        }
        try {
          const status = await LicensingServices.license.completeEnrollment(context.storeId, assertion)

          await AuthCollaborators.audit.record({
            type: 'LICENSE_ENROLLED', userId: context.actorUserId, actorId: context.actorUserId, idStore: context.storeId, ip: req.ip ?? null
          })
          res.status(200).json({ success: true, data: status })
        } catch (error) {
          if (!(error instanceof LicensingError)) throw error
          res.status(error.code === 'BILLING_UNAVAILABLE' ? 503 : 403).json({ success: false, code: error.code, error: error.message })
        }

        return
      }
      if (context.purpose === 'ACCOUNT_CONFIRM') {
        const account = context.actorUserId ? await AuthCollaborators.accountRepository.findById(context.actorUserId) : null

        if (!account || !context.confirmation) {
          res.status(403).json({ success: false, error: 'La confirmación ya no está disponible.' })

          return
        }
        // La contraseña pudo crearse mientras la ventana de Google seguía abierta.
        if (!(await AuthServices.accountSecurity.acceptsGoogle(account.id, context.confirmation.action))) {
          res.status(403).json({ success: false, code: 'PASSWORD_REQUIRED', error: PASSWORD_REQUIRED })

          return
        }
        // Tiene que ser el Google de esta cuenta: elegir otra en la ventana no confirma nada.
        await AuthServices.accountLinks.proveAccount(account, { identity: verified })
        const issued = identityProofs.issue({ userId: account.id, storeId: context.storeId, ...context.confirmation })

        await AuthCollaborators.audit.record({
          type: 'IDENTITY_CONFIRMED', userId: account.id, actorId: account.id, idStore: context.storeId, ip: req.ip ?? null,
          metadata: { action: context.confirmation.action }
        })
        res.status(200).json({ success: true, data: issued })

        return
      }
      if (context.purpose === 'ACCOUNT_LINK') {
        if (!context.actorUserId) {
          res.status(403).json({ success: false, error: 'La vinculación de cuenta ya no está disponible.' })

          return
        }
        const linked = await AuthServices.accountLinks.linkWithVerifiedIdentity(context.actorUserId, verified, req.ip ?? null)

        res.status(200).json({ success: true, data: linked })

        return
      }
      if (context.purpose === 'ACCOUNT_SWITCH') {
        const actorUserId = context.actorUserId
        const targetUserId = context.targetUserId

        if (!actorUserId || !targetUserId) {
          res.status(403).json({ success: false, error: 'El cambio de cuenta ya no está disponible.' })

          return
        }
        const other = await AuthServices.accountLinks.assertLinked(actorUserId, targetUserId, { identity: verified })

        if (context.storeId) {
          const availableStores = await listUserStores(other.id)

          if (!availableStores.some(store => store.idStore === context.storeId)) {
            res.status(403).json({ success: false, error: 'La cuenta no tiene acceso al comercio seleccionado.' })

            return
          }
        }
        await this.respondWithSession(req, res, other, context.storeId, undefined, async () => {
          await AuthServices.accountLinks.assertLinked(actorUserId, other.id)
          await AuthCollaborators.audit.record({
            type: 'ACCOUNT_SWITCHED', userId: other.id, actorId: actorUserId,
            idStore: context.storeId, ip: req.ip ?? null
          })
          await AuthServices.revokeToken.execute(readRefreshToken(req))
        })
        void AuthServices.accountLinks.noticeSwitch(actorUserId, other).catch(() => undefined)

        return
      }
      const login = await AuthServices.googleLogin.executeVerified(verified)

      await this.respondWithGoogleSession(req, res, login, context.storeId)
    } catch (error) {
      if (error instanceof AccountLinkError) {
        sendLinkError(res, error)

        return
      }
      if (error instanceof BrokerAssertionError) {
        res.status(401).json({ success: false, code: 'INVALID_IDENTITY_ASSERTION', error: error.message })

        return
      }
      if (error instanceof BrokerConfigurationError) {
        res.status(503).json({ success: false, code: 'IDENTITY_BROKER_MISCONFIGURED', error: error.message })

        return
      }
      const invitationCode = (error as { extensions?: { code?: unknown } })?.extensions?.code

      if (typeof invitationCode === 'string' && invitationCode.startsWith('INVITATION_')) {
        res.status(invitationCode === 'INVITATION_EXPIRED' ? 410 : 403).json({ success: false, code: invitationCode, error: (error as Error).message })

        return
      }
      res.status(500).json({ success: false, code: 'IDENTITY_COMPLETION_FAILED', error: 'No fue posible completar la autenticación por un error del servicio.' })
    }
  }

  /**
   * POST /api/auth/dev  (development only)
   * Quick login without credentials. Never in production; enabled with
   * NODE_ENV=development (only from this same machine) or ALLOW_DEV_LOGIN=true.
   * Otherwise it is indistinguishable from a 404.
   */
  loginDev = async (req: Request, res: Response): Promise<void> => {
    if (!isDevLoginAllowed(req)) {
      res.status(404).json({ success: false, error: 'Not found' })

      return
    }

    const body = (req.body ?? {}) as Record<string, unknown>
    const email = (process.env.DEV_LOGIN_EMAIL ?? (typeof body.email === 'string' ? body.email : ''))
      .trim().toLowerCase()

    if (!email) {
      res.status(400).json({ success: false, error: 'Define DEV_LOGIN_EMAIL (backend) o NEXT_PUBLIC_DEV_LOGIN_EMAIL (front).' })

      return
    }

    try {
      const account = await AuthCollaborators.accountRepository.findByEmail(email)

      if (!account) {
        res.status(404).json({ success: false, error: `La cuenta de desarrollo ${email} no existe.` })

        return
      }
      await this.respondWithSession(req, res, account, body.idStore)
    } catch {
      res.status(400).json({ success: false, error: 'Login failed' })
    }
  }

  /**
   * POST /api/auth/password
   * Email + password login. Only passwords chosen by the user are valid.
   */
  loginWithPassword = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, idStore } = (req.body ?? {}) as Record<string, unknown>

      if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
        res.status(400).json({ success: false, error: 'Correo y contraseña son obligatorios.' })

        return
      }

      const result = await AuthServices.loginUser.execute(email.trim().toLowerCase(), password)

      if (result.user?.id) await AuthServices.accountLinks.recordAuthentication(String(result.user.id))
      // Only failures count towards the account lock: a correct password resets it.
      await clearLoginAttempts(email).catch(() => undefined)
      await this.respondWithSession(req, res, result.user, idStore)
    } catch {
      // Same message (and counter) for unknown email, wrong or never-set password.
      const left = (res.locals.rateRemaining as Record<string, number> | undefined)?.[LOGIN_EMAIL_LIMIT.name]

      res.status(401).json({
        success: false,
        error: 'Correo o contraseña incorrectos.',
        ...(typeof left === 'number' ? { attemptsLeft: left } : {})
      })
    }
  }

  /**
   * POST /api/auth/password/forgot  { email, next? }
   * Same answer for every address (no account enumeration): 202, or 503 when this installation cannot send mail.
   */
  forgotPassword = async (req: Request, res: Response): Promise<void> => {
    if (!isEmailConfigured()) {
      res.status(503).json({
        success: false,
        code: 'EMAIL_UNAVAILABLE',
        error: 'Aquí no hay un correo configurado, así que no enviamos ningún enlace. Si eres el propietario, entra con Google y crea tu contraseña en Configuración → Mi perfil. Si eres empleado, recupérala con el código por WhatsApp o pídele ayuda al administrador.'
      })

      return
    }
    const { email, next } = (req.body ?? {}) as Record<string, unknown>

    await AuthServices.requestPasswordReset.execute({ email, next, ip: req.ip ?? null }).catch(() => undefined)
    res.status(202).json({
      success: true,
      message: 'Si el correo está registrado, recibirás un enlace para crear o restablecer tu contraseña.'
    })
  }

  /** GET /api/auth/password/recovery-options → channels the client may offer. */
  passwordRecoveryOptions = (_req: Request, res: Response): void => {
    res.status(200).json({ success: true, ...passwordRecoveryOptions() })
  }

  /**
   * POST /api/auth/password/whatsapp/start  { email, phone }
   * Sends a 6-digit code from the store's WhatsApp to the number registered
   * for that account. Unknown email or other number: same NOT_MATCHED answer.
   */
  startWhatsappRecovery = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, phone } = (req.body ?? {}) as Record<string, unknown>
      const result = await AuthServices.whatsappPasswordRecovery.start({ email, phone, ip: req.ip ?? null })

      res.status(200).json({ success: result.status === 'CODE_SENT', ...result })
    } catch (error) {
      console.error('[PasswordRecovery] start failed:', error instanceof Error ? error.message : error)
      res.status(500).json({ success: false, error: 'No pudimos procesar la solicitud. Intenta de nuevo.' })
    }
  }

  /** POST /api/auth/password/whatsapp/verify  { challenge, code } → reset token when valid. */
  verifyWhatsappRecovery = async (req: Request, res: Response): Promise<void> => {
    try {
      const { challenge, code } = (req.body ?? {}) as Record<string, unknown>
      const result = await AuthServices.whatsappPasswordRecovery.verify({ challenge, code, ip: req.ip ?? null })

      res.status(200).json({ success: result.status === 'VERIFIED', ...result })
    } catch (error) {
      console.error('[PasswordRecovery] verify failed:', error instanceof Error ? error.message : error)
      res.status(500).json({ success: false, error: 'No pudimos verificar el código. Intenta de nuevo.' })
    }
  }

  /** POST /api/auth/password/reset/check  { token } → { valid } (does not consume). */
  checkResetToken = async (req: Request, res: Response): Promise<void> => {
    const valid = await AuthServices.resetPassword.check((req.body ?? {}).token).catch(() => false)

    res.status(200).json({ success: true, valid })
  }

  /**
   * POST /api/auth/password/reset  { token, password }
   * Single use. Revokes every session; the user signs in again afterwards.
   */
  resetPassword = async (req: Request, res: Response): Promise<void> => {
    try {
      const { token, password } = (req.body ?? {}) as Record<string, unknown>
      const reset = await AuthServices.resetPassword.execute({ token, password })

      // A new password ends any retry lock of the account (password and recovery codes).
      await clearAccessLocks(reset.email, null).catch(() => undefined)
      clearRefreshCookie(res)
      res.status(200).json({ success: true, message: 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.' })
    } catch (error) {
      const message = error instanceof PasswordPolicyError || error instanceof InvalidResetTokenError
        ? error.message
        : 'No fue posible actualizar la contraseña.'

      res.status(400).json({ success: false, error: message })
    }
  }

  /**
   * POST /api/auth/register
   */
  register = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, name } = req.body

      if (!email || !password || !name) {
        res.status(400).json({
          success: false,
          error: 'Email, password and name are required'
        })

        return
      }

      const normalizedEmail = String(email).trim().toLowerCase()

      assertPasswordPolicy(password, normalizedEmail)
      // Argument order is (name, email, password).
      const result = await AuthServices.createUser.execute(String(name), normalizedEmail, String(password))

      if (result.user?.id) {
        await AuthCollaborators.userSecurityRepository.markPasswordSet(String(result.user.id), new Date())
      }

      // Registration does not open a session: the user signs in afterwards.
      res.status(201).json({
        success: true,
        data: { user: { id: result.user?.id, email: result.user?.email, name: result.user?.name } }
      })
    } catch (error: unknown) {
      res.status(400).json({
        success: false,
        error: typeof error === 'object' && error !== null && 'message' in error ? (error as { message?: string }).message : 'Register failed'
      })
    }
  }

  /**
   * POST /api/auth/refresh
   * Rotates the refresh token (reuse-detection aware) and returns a new access
   * token. Sets the rotated refresh token as a new HttpOnly cookie.
   *
   * On any failure the refresh cookie is cleared and a 401 is returned so the
   * client treats the session as ended.
   */
  refresh = async (req: Request, res: Response): Promise<void> => {
    try {
      const rawToken = readRefreshToken(req)
      const result = await AuthServices.refreshToken.execute(
        rawToken,
        req.headers['user-agent'] ?? null
      )

      setRefreshCookie(res, result.refreshToken, result.refreshExpiresInSeconds)
      // A session used from a paired browser belongs to that device (who is on it, revocation).
      await devicePairing().linkBrowserSession(deviceOriginOf(req), result.familyId)
        .catch((error: unknown) => { console.error('[device-pairing] link on refresh:', error instanceof Error ? error.message : error) })

      res.status(200).json({
        success: true,
        message: 'Token refreshed',
        data: {
          token: result.accessToken,
          refreshExpiresInSeconds: result.refreshExpiresInSeconds
        }
      })
    } catch (error) {
      // Infrastructure failure (DB down, timeout…): the session may still be
      // valid. Keep the cookie and answer 503 so the client retries instead
      // of logging the user out.
      if (!(error instanceof RefreshTokenError)) {
        res.status(503).json({ success: false, code: 'UNAVAILABLE', error: 'Session refresh temporarily unavailable' })

        return
      }

      clearRefreshCookie(res)

      const code = error.code

      // Reuse detection is a security event; still return 401 to the client.
      res.status(401).json({
        success: false,
        code,
        error: 'Session could not be refreshed'
      })
    }
  }

  /**
   * POST /api/auth/logout
   * Revokes the refresh-token family (server-side) and clears the cookie.
   * Idempotent: always returns success so client logout never blocks.
   */
  logout = async (req: Request, res: Response): Promise<void> => {
    try {
      const rawToken = readRefreshToken(req)

      await AuthServices.revokeToken.execute(rawToken)
    } catch {
      // Swallow: logout must not fail for the client.
    } finally {
      clearRefreshCookie(res)
    }

    res.status(200).json({ success: true, message: 'Logged out' })
  }
}
