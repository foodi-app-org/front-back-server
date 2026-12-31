import {
 createHash, randomBytes, timingSafeEqual
} from 'node:crypto'

import { isOrchestrated, publicOrigin } from '../../../shared/infrastructure/runtime/orchestration'
import { getLocalIpv4, lanHostname } from '../../../shared/utils/network.utils'

/**
 * Invitation token: `<idStore>.<secret>`.
 * The store id only routes the lookup to the right tenant; the secret
 * (32 random bytes) is never stored, only its SHA-256.
 */
export const createInvitationToken = (idStore: string): { token: string, tokenHash: string } => {
  const secret = randomBytes(32).toString('base64url')

  return { token: `${idStore}.${secret}`, tokenHash: hashSecret(secret) }
}

export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex')

export const parseInvitationToken = (token: unknown): { idStore: string, tokenHash: string } | null => {
  if (typeof token !== 'string' || token.length > 200) return null

  const separator = token.lastIndexOf('.')

  if (separator <= 0) return null

  const idStore = token.slice(0, separator)
  const secret = token.slice(separator + 1)

  if (!/^[a-zA-Z0-9_-]{1,36}$/.test(idStore) || !/^[A-Za-z0-9_-]{40,60}$/.test(secret)) return null

  return { idStore, tokenHash: hashSecret(secret) }
}

export const sameHash = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')

  return left.length === right.length && timingSafeEqual(left, right)
}

export const INVITATION_TTL_HOURS = Math.min(
  Math.max(Number(process.env.EMPLOYEE_INVITATION_TTL_HOURS ?? 72) || 72, 1),
  24 * 14
)

/**
 * Base URL of the admin app used in invitation links.
 *
 * 1. INVITATION_BASE_URL (explicit override).
 * 2. Production: ADMIN_APP_URL (or FRONT_URL) when configured.
 * 3. POS_PUBLIC_ORIGIN: the origin the desktop shell actually serves (its
 *    port is OS-assigned, so it cannot be a fixed setting).
 * 4. Development: http://<LAN IPv4>:<ADMIN_APP_PORT|3000>, so the link opens
 *    from any phone on the same Wi‑Fi.
 */
export const invitationBaseUrl = (): string => {
  const runtime = publicOrigin()

  if (isOrchestrated() && process.env.POS_SERVICES_FILE && runtime) return runtime

  const explicit = process.env.INVITATION_BASE_URL?.trim()

  if (explicit) return explicit.replace(/\/+$/, '')

  const configured = process.env.ADMIN_APP_URL ?? process.env.FRONT_URL

  if (process.env.NODE_ENV === 'production' && configured) return configured.replace(/\/+$/, '')

  if (runtime) return runtime

  if (process.env.NODE_ENV !== 'production') {
    const port = process.env.ADMIN_APP_PORT ?? '3000'
    const ip = getLocalIpv4()

    return `http://${ip ? lanHostname(ip) : 'localhost'}:${port}`
  }

  return 'http://localhost:3000'
}

export const invitationUrl = (token: string): string =>
  `${invitationBaseUrl()}/invitation/${encodeURIComponent(token)}`
