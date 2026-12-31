import { CookieOptions, Response } from 'express'

/**
 * Name of the HttpOnly refresh-token cookie. It is intentionally scoped to the
 * refresh endpoint path so it is not sent on every request.
 */
export const REFRESH_COOKIE_NAME = 'rt'

/**
 * Path the refresh cookie is scoped to. The browser only attaches it to
 * requests under this path (refresh + logout live here).
 */
export const REFRESH_COOKIE_PATH = '/api/auth'

type RequestLike = { secure?: boolean, headers?: Record<string, string | string[] | undefined> } | undefined

/**
 * Whether the request reached us over HTTPS (directly or through a proxy
 * that sets X-Forwarded-Proto).
 */
const servedOverHttps = (req: RequestLike): boolean => {
  if (req?.secure) return true
  const forwarded = req?.headers?.['x-forwarded-proto']
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded

  return String(proto ?? '').split(',')[0].trim().toLowerCase() === 'https'
}

/**
 * HTTPS-only flag of the refresh cookie.
 *
 * Browsers DROP `secure` cookies on plain http://, so tying it to
 * NODE_ENV=production broke closed POS deployments served over http (no
 * refresh → everybody logged out when the 15-min access token expires).
 *  - COOKIE_SECURE=auto (default): secure only when the request came over HTTPS.
 *  - COOKIE_SECURE=true / false: force it.
 */
export const refreshCookieSecurity = (
  req: RequestLike,
  mode: string | undefined = process.env.COOKIE_SECURE
): { secure: boolean, sameSite: 'none' | 'lax' } => {
  const value = String(mode ?? 'auto').trim().toLowerCase()
  const secure = value === 'true' ? true : value === 'false' ? false : servedOverHttps(req)

  // 'none' (cross-site admin/API domains) is only valid with secure.
  return { secure, sameSite: secure ? 'none' : 'lax' }
}

/**
 * Builds cookie options for the refresh token.
 *
 * - httpOnly: not readable from JS (XSS mitigation).
 * - secure / sameSite: see refreshCookieSecurity.
 * - path: only sent to the refresh/logout endpoints.
 */
const baseOptions = (res: Response): CookieOptions => ({
  httpOnly: true,
  ...refreshCookieSecurity(res.req),
  path: REFRESH_COOKIE_PATH
})

/**
 * Sets the refresh-token cookie on the response.
 *
 * @param res - Express response.
 * @param token - Raw refresh JWT.
 * @param maxAgeSeconds - Cookie lifetime in seconds.
 */
export const setRefreshCookie = (
  res: Response,
  token: string,
  maxAgeSeconds: number
): void => {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...baseOptions(res),
    maxAge: maxAgeSeconds * 1000
  })
}

/**
 * Clears the refresh-token cookie (logout / invalidation).
 *
 * @param res - Express response.
 */
export const clearRefreshCookie = (res: Response): void => {
  res.clearCookie(REFRESH_COOKIE_NAME, baseOptions(res))
}
