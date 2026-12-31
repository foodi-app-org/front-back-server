import { USABLE_ELIGIBILITY } from '../domain/eligibility'
import {
 levelRank, type ProgramAchievement, type ProgramDefinition, type ProgramLevel,projectProgramLevel, sortLevels
} from '../domain/program'
import type { RewardCondition, RewardRule } from '../domain/rule-engine'
import type { FeatureAccess, RewardsProgramService } from './program-service'

type Snapshot = Awaited<ReturnType<RewardsProgramService['snapshot']>>
export type SyncView = { status: 'NOT_LINKED' | 'PENDING' | 'SYNCED' | 'ERROR' | 'CENTRAL'; pending: number; quarantined: number; capturedThrough: string | null }

const conditions = (rule: RewardRule): RewardCondition[] =>
  'all' in rule ? rule.all.flatMap(conditions) : 'any' in rule ? rule.any.flatMap(conditions) : [rule]

/** The condition furthest from its target drives the progress bar of a composite rule. */
function progressOf(rule: RewardRule, readings: Record<string, { value: string; unit: string }>) {
  let best: { metric: string; unit: string; progress: string | null; target: string; ratio: number } | null = null

  for (const c of conditions(rule)) {
    const actual = readings[c.metric]?.value ?? null
    const ratio = actual === null ? 0 : Number(BigInt(actual) * 10_000n / (BigInt(c.value) || 1n)) / 10_000

    if (!best || ratio < best.ratio) best = { metric: c.metric, unit: c.unit, progress: actual, target: c.value, ratio }
  }

  return best
}

const USABLE = new Set([...USABLE_ELIGIBILITY, 'NOT_GATED'])

export function featureView(access: FeatureAccess, definition: ProgramDefinition) {
  const f = access.feature
  const unlocker = definition.achievements.find(a => a.code === f?.unlockedBy)

  return {
    key: access.key, state: access.state,
    name: f?.name ?? access.key, description: f?.description ?? '', icon: f?.icon ?? 'lock',
    lockedTitle: f?.lockedTitle ?? '', lockedDescription: f?.lockedDescription ?? '',
    actionLabel: f?.actionLabel ?? '', actionHref: f?.actionHref ?? '/',
    unlockedBy: f?.unlockedBy ?? '', unlockedByName: unlocker?.name ?? '',
    duration: access.entitlement?.duration ?? f?.duration ?? 'PERMANENT', revocation: access.entitlement?.revocation ?? f?.revocation ?? 'FRAUD_ONLY',
    source: access.entitlement?.source ?? null, confirmation: access.entitlement?.confirmation ?? null, grantedAt: access.entitlement?.grantedAt ?? null,
    vestedAt: access.entitlement?.vestedAt ?? null, graceEndsAt: access.graceEndsAt ?? null
  }
}

export function profileView(storeId: string, snap: Snapshot, sync: SyncView) {
  const definition = snap.program.definition
  const readings = snap.profile.metricsJson ? JSON.parse(snap.profile.metricsJson) as Record<string, { value: string; unit: string }> : {}
  const rows = new Map(snap.achievements.map(a => [a.code, a]))
  // Current level: only medals whose facts still hold (see readRewardsStanding).
  const earned = snap.standing.backed
  const projection = projectProgramLevel(definition.levels, snap.xp, earned)
  const names = new Map(definition.achievements.map(a => [a.code, a.name]))
  const featureState = new Map(snap.features.map(f => [f.key, f.state]))
  const currentRank = levelRank(definition.levels, projection.current.code)
  const level = (l: ProgramLevel, index: number) => ({
    ...l,
    requiresNames: l.requires.map(code => names.get(code) ?? code),
    unlocks: l.requires.flatMap(code => definition.achievements.find(a => a.code === code)?.unlocks ?? []),
    state: index < currentRank ? 'REACHED' : index === currentRank ? 'CURRENT' : 'LOCKED'
  })
  const levels = sortLevels(definition.levels).map(level)
  const byCode = (code: string) => levels.find(l => l.code === code) ?? levels[0]
  const achievement = (a: ProgramAchievement) => {
    const row = rows.get(a.code)
    const rule = row ? JSON.parse(row.ruleJson) as RewardRule : a.rule
    const p = a.status === 'DRAFT' ? null : progressOf(rule, readings)
    let state: string

    if (a.status === 'DRAFT') state = 'DRAFT'
    else if (row?.status === 'EARNED') state = sync.status !== 'NOT_LINKED' && sync.status !== 'CENTRAL' && row.confirmation === 'LOCAL' ? 'PENDING_VALIDATION' : 'EARNED'
    else if (row?.status === 'REVOKED') state = 'REVOKED'
    // Usable states (incl. PROVISIONAL and GRACE_PERIOD) let the merchant work toward the medal.
    else if (a.requiresFeature && !USABLE.has(featureState.get(a.requiresFeature) ?? 'NOT_GATED')) state = 'LOCKED'
    else if (p?.progress && BigInt(p.progress) > 0n) state = 'IN_PROGRESS'
    else state = 'AVAILABLE'

    return {
      code: a.code, name: a.name, description: a.description, category: a.category, icon: a.icon, color: a.color, shape: a.shape,
      rarity: a.rarity, xp: row ? Number(row.xp) : a.xp, frequency: a.frequency, validation: a.validation, state,
      draftReason: a.draftReason ?? null, metric: p?.metric ?? null, unit: p?.unit ?? null, progress: p?.progress ?? null, target: p?.target ?? null,
      earnedAt: row?.earnedAt ?? null, confirmation: row?.confirmation ?? null, unlocks: a.unlocks,
      requiresFeature: a.requiresFeature ?? null,
      // Historical medal whose facts no longer hold (e.g. its sale was refunded): kept, shown as history.
      backed: row?.status === 'EARNED' ? !row.unbackedSince : null
    }
  }

  return {
    storeId,
    programName: definition.name,
    programVersion: snap.program.version,
    xp: snap.xp,
    historicalXp: snap.standing.historicalXp,
    pausedXp: snap.standing.pausedXp,
    level: byCode(projection.current.code),
    next: projection.next ? byCode(projection.next.code) : null,
    highest: byCode(snap.profile.highestLevel),
    remainingXp: projection.remainingXp,
    progressBasisPoints: projection.progressBasisPoints,
    missingRequirements: projection.missingRequirements.map(code => names.get(code) ?? code),
    streak: Number(readings['sales.active_days.current']?.value ?? 0),
    levels,
    achievements: definition.achievements.map(achievement),
    features: snap.features.map(f => featureView(f, definition)),
    history: snap.history,
    notifications: snap.notifications.map(n => ({ id: n.id, kind: n.kind, payload: n.payloadJson, createdAt: n.createdAt })),
    metricsAt: snap.profile.metricsAt,
    confirmedLevel: snap.profile.confirmedLevel ? byCode(snap.profile.confirmedLevel) : null,
    confirmedXp: snap.profile.confirmedXp,
    confirmedAt: snap.profile.confirmedAt,
    sync
  }
}
