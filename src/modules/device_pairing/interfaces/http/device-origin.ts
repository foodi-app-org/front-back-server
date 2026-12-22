import { networkInterfaces } from 'node:os'

import type { Request, Response } from 'express'

import { refreshCookieSecurity } from '../../../auth/interfaces/res/cookies/refresh-token.cookie'
import { type DeviceOrigin,isLoopbackIp } from '../../domain/device-pairing'

export const DEVICE_COOKIE_NAME = 'pos_device'
/** Browsers cap cookie lifetime at 400 days. */
const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 3_600_000

type RequestLike = Pick<Request, 'ip' | 'headers'> & {
  socket?: { remoteAddress?: string }
  cookies?: Record<string, unknown>
}

let ownAddresses: { at: number, values: Set<string> } | null = null
/** Addresses of this computer: opening the LAN address in its own browser is still the server. */
const isOwnAddress = (ip: string): boolean => {
  if (!ownAddresses || Date.now() - ownAddresses.at > 60_000) {
    const values = new Set<string>()

    for (const list of Object.values(networkInterfaces())) for (const item of list ?? []) values.add(item.address)
    ownAddresses = { at: Date.now(), values }
  }

  return ownAddresses.values.has(ip.startsWith('::ffff:') ? ip.slice(7) : ip)
}

/** Address of the server computer itself (loopback or one of its interfaces). */
export const isServerAddress = (ip: string | null | undefined): boolean =>
  isLoopbackIp(ip ?? null) || (Boolean(ip) && isOwnAddress(String(ip)))

/**
 * Origin as the server can prove it. `req.ip` is the socket address, or the LAN client address
 * only when the desktop LAN gateway authenticated itself (server.ts); `trust proxy` is off.
 */
export const deviceOriginOf = (req: RequestLike | undefined | null): DeviceOrigin => {
  const ip = req ? String(req.ip ?? req.socket?.remoteAddress ?? '') || null : null
  const cookie = req?.cookies?.[DEVICE_COOKIE_NAME]
  const userAgent = req?.headers?.['user-agent']

  return {
    ip,
    // Loopback or one of this computer's addresses: the server computer. Unknown origin is not.
    isServer: isServerAddress(ip),
    secret: typeof cookie === 'string' ? cookie : null,
    userAgent: typeof userAgent === 'string' ? userAgent : null
  }
}

/** HttpOnly device cookie for every path: GraphQL (/graphql) and auth (/api/auth) both read it. */
export const setDeviceCookie = (res: Response, secret: string): void => {
  res.cookie(DEVICE_COOKIE_NAME, secret, {
    httpOnly: true,
    ...refreshCookieSecurity(res.req),
    path: '/',
    maxAge: DEVICE_COOKIE_MAX_AGE_MS
  })
}
