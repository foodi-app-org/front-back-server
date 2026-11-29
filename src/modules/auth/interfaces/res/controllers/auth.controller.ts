import { Request, Response } from 'express'

import { listUserStores } from '../../../../../shared/infrastructure/authorization/access-resolver'
import { StoreServicesPublic } from '../../../../store/infrastructure/services'
import { issueRefreshTokenForLogin, RefreshTokenError } from '../../../application/use-cases/refresh-token.use-case'
import { AuthCollaborators, AuthServices } from '../../../infrastructure/services'
import {
  clearRefreshCookie,
  REFRESH_COOKIE_NAME,
  setRefreshCookie
} from '../cookies/refresh-token.cookie'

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

export class AuthController {
  /**
   * POST /api/auth
   * Authenticates the user, sets the refresh token as an HttpOnly cookie and
   * returns the access token in the JSON body. The refresh token is NOT part
   * of the JSON response anymore.
   */
  /**
   * Builds the session response shared by every login method: resolves the
   * stores the user can open (owner or ACTIVE employee), honours the
   * preferred store when the user belongs to it, and issues the refresh
   * token cookie.
   */
  private respondWithSession = async (
    req: Request,
    res: Response,
    user: { id?: unknown, email?: unknown, name?: unknown } | null | undefined,
    token: string,
    preferredStore: unknown
  ): Promise<void> => {
    const userId = user?.id ? String(user.id) : ''

    const stores = userId ? await listUserStores(userId) : []
    const preferred = typeof preferredStore === 'string'
      ? stores.find(item => item.idStore === preferredStore)
      : undefined

    let store = userId ? await StoreServicesPublic.findByUserId.execute(userId) : null

    if (preferred) {
      store = await StoreServicesPublic.findById.execute(preferred.idStore)
    } else if (!store && stores.length > 0) {
      store = await StoreServicesPublic.findById.execute(stores[0].idStore)
    }

    let refreshExpiresInSeconds = 0
    if (userId) {
      const issued = await issueRefreshTokenForLogin({
        refreshTokenRepository: AuthCollaborators.refreshTokenRepository,
        tokenService: AuthCollaborators.tokenService,
        userId,
        email: String(user?.email ?? ''),
        name: String(user?.name ?? ''),
        userAgent: req.headers['user-agent'] ?? null
      })
      setRefreshCookie(res, issued.refreshToken, issued.refreshExpiresInSeconds)
      refreshExpiresInSeconds = issued.refreshExpiresInSeconds
    }

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        user,
        token,
        store,
        stores,
        // Hint only; the actual refresh token lives in the HttpOnly cookie.
        refreshExpiresInSeconds
      }
    })
  }

  private loginError = (res: Response, error: unknown, fallback = 'Login failed'): void => {
    res.status(400).json({
      success: false,
      error: typeof error === 'object' && error !== null && 'message' in error ? (error as { message?: string }).message : fallback
    })
  }

  /**
   * POST /api/auth
   * Legacy/social login. NOTE: `createUser` does not verify the password of an
   * existing account; kept unchanged for the current Google flow.
   */
  login = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, idStore } = req.body
      const result = await AuthServices.createUser.execute(email, email, password)
      await this.respondWithSession(req, res, result.user, result.token, idStore)
    } catch (error) {
      this.loginError(res, error)
    }
  }

  /**
   * POST /api/auth/password
   * Email + password login that verifies the password hash (employees
   * activated by invitation).
   */
  loginWithPassword = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, idStore } = (req.body ?? {}) as Record<string, unknown>

      if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
        res.status(400).json({ success: false, error: 'Correo y contraseña son obligatorios.' })
        return
      }

      const result = await AuthServices.loginUser.execute(email.trim().toLowerCase(), password)
      await this.respondWithSession(req, res, result.user, result.token, idStore)
    } catch {
      // Same message for unknown email and wrong password (no enumeration).
      res.status(401).json({ success: false, error: 'Correo o contraseña incorrectos.' })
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

      const result = await AuthServices.createUser.execute(email, password, name)

      res.status(201).json({
        success: true,
        data: result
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

      res.status(200).json({
        success: true,
        message: 'Token refreshed',
        data: {
          token: result.accessToken,
          refreshExpiresInSeconds: result.refreshExpiresInSeconds
        }
      })
    } catch (error) {
      clearRefreshCookie(res)

      const code = error instanceof RefreshTokenError ? error.code : 'INVALID'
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
