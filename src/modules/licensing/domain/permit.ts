import {
 createPublicKey, type KeyObject,verify
} from 'crypto'

/**
 * Signed operating permit issued by api_transactions (EdDSA). Port of the reference verifier
 * `api_transactions/src/modules/billing/contracts/pos-permit-verifier.ts` (POS-CONTRACT.md §3–4).
 * Verified and evaluated locally, also offline. No runtime dependencies (packaged backend runs Node 16).
 */
export interface PermitClaims {
  typ: 'pos-entitlement'
  v: 1
  iss: string
  aud: 'pos'
  /** Billing store. */
  sub: string
  /** Installation (this server, for this store). */
  ins: string
  seq: number
  iat: number
  nbf: number
  exp: number
  mode: 'OBSERVE' | 'ENFORCE'
  allowed: boolean
  status: string
  reason: string | null
  entitledUntil: string | null
  trialEndsAt: string | null
  coverageEndsAt: string | null
  refreshAfter: string
  offlineUntil: string
  openOrdersGraceSeconds: number
  plan: { code: string | null, limits: Record<string, unknown>, features: string[] }
}

export type LicenseState =
  | 'TRIALING' | 'ACTIVE' | 'PAST_DUE'
  | 'BLOCKED_TRIAL_EXPIRED' | 'BLOCKED_UNPAID' | 'BLOCKED_PAYMENT_REVERSED' | 'BLOCKED_CANCELED' | 'BLOCKED_ADMIN' | 'BLOCKED_NO_LICENSE'
  /** Technical: could not verify with the cloud within the offline window. Not a debt. */
  | 'LICENSE_UNVERIFIED'

export interface Jwks { keys: Array<Record<string, unknown>> }

export class PermitRejectedError extends Error {}
/** The `kid` is not among the trusted keys: the JWKS may be reloaded once (if allowed). */
export class UnknownKeyError extends PermitRejectedError {}

export interface StoredPermit {
  token: string
  claims: PermitClaims
  /** Greatest trusted instant seen (permit iat and local clock): a rewound clock cannot extend the license. */
  maxTrustedTimeMs: number
}

const part = (token: string, index: number): Record<string, unknown> => {
  const segment = token.split('.')[index]

  if (!segment) throw new PermitRejectedError('permiso mal formado')
  try {
    const value = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as unknown

    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('no object')

    return value as Record<string, unknown>
  } catch {
    throw new PermitRejectedError('permiso mal formado')
  }
}
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isInstant = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))
const isNullableInstant = (v: unknown): v is string | null => v === null || isInstant(v)
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string'

/** Shape check of the payload (the signature is verified before). */
export const parseClaims = (p: Record<string, unknown>): PermitClaims | null => {
  const plan = p.plan as Record<string, unknown> | null | undefined
  const ok = p.typ === 'pos-entitlement' && p.v === 1 && typeof p.iss === 'string' && p.aud === 'pos' &&
    typeof p.sub === 'string' && p.sub.length > 0 && typeof p.ins === 'string' && p.ins.length > 0 &&
    isCount(p.seq) && isCount(p.iat) && isCount(p.nbf) && isCount(p.exp) &&
    (p.mode === 'OBSERVE' || p.mode === 'ENFORCE') && typeof p.allowed === 'boolean' && typeof p.status === 'string' &&
    isNullableString(p.reason) && isNullableInstant(p.entitledUntil) && isNullableInstant(p.trialEndsAt) &&
    isNullableInstant(p.coverageEndsAt) && isInstant(p.refreshAfter) && isInstant(p.offlineUntil) && isCount(p.openOrdersGraceSeconds) &&
    !!plan && typeof plan === 'object' && isNullableString(plan.code) &&
    Array.isArray(plan.features) && plan.features.every(f => typeof f === 'string') &&
    !!plan.limits && typeof plan.limits === 'object' && !Array.isArray(plan.limits)

  return ok ? p as unknown as PermitClaims : null
}

/** Verifies signature (EdDSA only, no algorithm switch), type, issuer, store and installation. */
export const verifyPermit = (
  token: string,
  jwks: Jwks,
  expected: { issuer: string, storeId: string, installationId: string }
): PermitClaims => {
  if (typeof token !== 'string' || token.length > 16_384 || token.split('.').length !== 3) throw new PermitRejectedError('permiso mal formado')
  const header = part(token, 0)

  if (header.alg !== 'EdDSA' || typeof header.kid !== 'string' || !header.kid) throw new PermitRejectedError('cabecera no permitida')
  const jwk = jwks.keys.find(key => key.kid === header.kid)

  if (!jwk) throw new UnknownKeyError('llave de firma desconocida')
  let key: KeyObject

  try {
    key = createPublicKey({ key: jwk as never, format: 'jwk' })
  } catch {
    throw new PermitRejectedError('llave de firma inválida')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new PermitRejectedError('llave de firma inválida')
  const [h, p, s] = token.split('.') as [string, string, string]

  if (!verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) throw new PermitRejectedError('firma inválida')
  const claims = parseClaims(part(token, 1))

  if (!claims) throw new PermitRejectedError('permiso incompleto')
  if (claims.iss !== expected.issuer) throw new PermitRejectedError('permiso de otro emisor')
  if (claims.sub !== expected.storeId || claims.ins !== expected.installationId) throw new PermitRejectedError('permiso de otra tienda o instalación')

  return claims
}

/** Anti-rollback: discards permits with a lower seq, or the same seq issued earlier. */
export const isOlder = (candidate: PermitClaims, current: PermitClaims | null): boolean =>
  current !== null && (candidate.seq < current.seq || (candidate.seq === current.seq && candidate.iat < current.iat))

/** Decision time: the local clock may move forward, never behind the greatest trusted instant. */
export const trustedNow = (stored: StoredPermit | null, localNow: Date): Date =>
  new Date(Math.max(localNow.getTime(), stored?.maxTrustedTimeMs ?? 0))

export interface LicenseDecision {
  state: LicenseState
  /** May start new commercial operations (before applying OBSERVE). */
  commercialAllowed: boolean
  /** Billing asks to enforce (ENFORCE) or only to report (OBSERVE). */
  enforced: boolean
  cutoffAt: Date | null
  refreshDue: boolean
}

const blockedState = (reason: string | null): LicenseState => {
  switch (reason) {
    case 'ADMIN_HOLD': return 'BLOCKED_ADMIN'
    case 'PAYMENT_REVERSED': return 'BLOCKED_PAYMENT_REVERSED'
    case 'CANCELED': return 'BLOCKED_CANCELED'
    case 'TRIAL_EXPIRED': return 'BLOCKED_TRIAL_EXPIRED'
    case 'NO_TRIAL': return 'BLOCKED_NO_LICENSE'
    default: return 'BLOCKED_UNPAID'
  }
}

/** Evaluates the stored permit at the trusted time. Works offline. */
export const evaluatePermit = (stored: StoredPermit | null, now: Date): LicenseDecision => {
  if (stored === null) return { state: 'BLOCKED_NO_LICENSE', commercialAllowed: false, enforced: true, cutoffAt: null, refreshDue: true }
  const c = stored.claims
  const t = now.getTime()
  const entitledUntil = c.entitledUntil !== null ? Date.parse(c.entitledUntil) : null
  const offlineUntil = Math.min(Date.parse(c.offlineUntil), c.exp * 1000)
  let state: LicenseState
  let cutoff: number | null

  if (!c.allowed) {
    state = blockedState(c.reason)
    cutoff = c.iat * 1000
  } else if (entitledUntil === null || t >= entitledUntil) {
    // Commercial cutoff from data already on the device (works offline).
    state = c.coverageEndsAt === null ? 'BLOCKED_TRIAL_EXPIRED' : 'BLOCKED_UNPAID'
    cutoff = entitledUntil ?? c.iat * 1000
  } else if (t < c.nbf * 1000 || t >= offlineUntil) {
    state = 'LICENSE_UNVERIFIED'
    cutoff = offlineUntil
  } else {
    state = c.status === 'TRIALING' ? 'TRIALING' : c.status === 'PAST_DUE' ? 'PAST_DUE' : 'ACTIVE'
    cutoff = null
  }

  return {
    state,
    commercialAllowed: cutoff === null,
    enforced: c.mode === 'ENFORCE',
    cutoffAt: cutoff === null ? null : new Date(cutoff),
    refreshDue: t >= Date.parse(c.refreshAfter) || cutoff !== null
  }
}
