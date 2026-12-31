/**
 * Commercial eligibility of a functional benefit (WhatsApp, employee invitations…), separate from
 * the historical medal that unlocked it. A medal is history; a benefit needs current backing.
 *
 * Lifecycle of an entitlement granted by an achievement:
 *   PROVISIONAL  — unlocked and usable; its backing (the unlocking rule) still holds, not vested yet.
 *   UNLOCKED     — vested: it no longer depends on later refunds (only an administrative revocation).
 *   GRACE_PERIOD — backing lost (e.g. the only sale was fully refunded) — still usable for a while.
 *   RESTRICTED   — backing lost and the grace period ended: expansion operations are blocked;
 *                  nothing is deleted and it recovers automatically when the backing returns.
 * Entitlements granted to existing merchants (GRANDFATHERED) and those vested are never restricted
 * by refunds. Rules are infrastructure policy, versioned, never configured by the merchant.
 */
export const ELIGIBILITY_POLICY_V1 = Object.freeze({
  version: 1,
  /** Vests with sustained, repeated activity: N effective sales on at least M distinct Bogotá days… */
  vestMinEffectiveSales: 3,
  vestMinActiveDays: 2,
  /** …or when its backing held continuously for the refund window. */
  vestAfterBackedDays: 30,
  /** Usable time after losing the backing (a mistaken refund followed by a new sale never blocks). */
  graceHours: 48
})

export type EligibilityPolicy = typeof ELIGIBILITY_POLICY_V1

export type EligibilityState = 'PROVISIONAL' | 'UNLOCKED' | 'GRACE_PERIOD' | 'RESTRICTED'

export type EligibilitySnapshot = {
  vestedAt: string | null
  backedSince: string | null
  unbackedSince: string | null
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** States that allow the gated operations. RESTRICTED blocks only expansion, never existing data. */
export const USABLE_ELIGIBILITY: ReadonlySet<string> = new Set(['UNLOCKED', 'PROVISIONAL', 'GRACE_PERIOD'])

export function eligibilityState(e: EligibilitySnapshot, now: Date, policy: EligibilityPolicy = ELIGIBILITY_POLICY_V1): EligibilityState {
  if (e.vestedAt) return 'UNLOCKED'
  if (!e.unbackedSince) return 'PROVISIONAL'

  return now.getTime() < graceEndsAt(e.unbackedSince, policy) ? 'GRACE_PERIOD' : 'RESTRICTED'
}

export const graceEndsAt = (unbackedSince: string, policy: EligibilityPolicy = ELIGIBILITY_POLICY_V1): number =>
  Date.parse(unbackedSince) + policy.graceHours * HOUR_MS

export type VestingEvidence = { effectiveSales: number; activeDays: number }

export function shouldVest(e: EligibilitySnapshot, evidence: VestingEvidence, now: Date, policy: EligibilityPolicy = ELIGIBILITY_POLICY_V1): boolean {
  if (e.vestedAt || e.unbackedSince || !e.backedSince) return false
  if (evidence.effectiveSales >= policy.vestMinEffectiveSales && evidence.activeDays >= policy.vestMinActiveDays) return true

  return now.getTime() - Date.parse(e.backedSince) >= policy.vestAfterBackedDays * DAY_MS
}

export type EligibilityTransition =
  | { kind: 'NONE' }
  | { kind: 'BACKING_LOST'; patch: Partial<EligibilitySnapshot> }
  | { kind: 'BACKING_RESTORED'; patch: Partial<EligibilitySnapshot> }
  | { kind: 'VESTED'; patch: Partial<EligibilitySnapshot> }
  /** Rows granted before the policy existed get their backing start once. */
  | { kind: 'BACKING_CONFIRMED'; patch: Partial<EligibilitySnapshot> }

/**
 * Next stored state from the current backing. Pure and idempotent: the same facts always yield
 * NONE on a second run, so retries, duplicated events and replays never add transitions.
 * `backed === null` means the backing could not be evaluated (missing metric): nothing changes.
 */
export function nextEligibility(e: EligibilitySnapshot, backed: boolean | null, evidence: VestingEvidence, now: Date, policy: EligibilityPolicy = ELIGIBILITY_POLICY_V1): EligibilityTransition {
  if (e.vestedAt || backed === null) return { kind: 'NONE' }
  const at = now.toISOString()

  if (!backed) return e.unbackedSince ? { kind: 'NONE' } : { kind: 'BACKING_LOST', patch: { unbackedSince: at, backedSince: null } }
  if (e.unbackedSince) return { kind: 'BACKING_RESTORED', patch: { unbackedSince: null, backedSince: at } }
  const current = { ...e, backedSince: e.backedSince ?? at }

  if (shouldVest(current, evidence, now, policy)) return { kind: 'VESTED', patch: { vestedAt: at, backedSince: current.backedSince } }

  return e.backedSince ? { kind: 'NONE' } : { kind: 'BACKING_CONFIRMED', patch: { backedSince: at } }
}
