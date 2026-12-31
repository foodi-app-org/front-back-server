import {
 type MetricDefinition, type RewardRule,validateRewardRule
} from './rule-engine'

/**
 * Official progression program of the platform. It is data, versioned and published centrally:
 * names, thresholds, colors, prerequisites and benefits are never hard-coded in clients.
 */
export const ACHIEVEMENT_CATEGORIES = ['sales', 'finance', 'inventory', 'employees', 'technology', 'trajectory', 'consistency', 'seasons', 'special'] as const
export const RARITIES = ['common', 'rare', 'epic', 'legendary'] as const
export const FEATURE_DURATIONS = ['PERMANENT', 'WHILE_LEVEL_ACTIVE', 'TIME_LIMITED', 'CAMPAIGN_DURATION'] as const
export const REVOCATION_POLICIES = ['AUTOMATIC', 'ADMIN_REVIEW', 'NOT_ON_LEVEL_DROP', 'FRAUD_ONLY', 'EXPLICIT_CONDITIONS'] as const
export const VALIDATIONS = ['IMMEDIATE', 'PERIODIC', 'AT_CLOSE', 'AFTER_GRACE', 'ADMIN_APPROVAL', 'HYBRID'] as const
export const FREQUENCIES = ['ONCE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY', 'CUMULATIVE', 'CAMPAIGN', 'SEASON', 'ROLLING', 'REPEATABLE'] as const
export const BADGE_SHAPES = ['circle', 'shield', 'hexagon', 'star'] as const

export type AchievementCategory = typeof ACHIEVEMENT_CATEGORIES[number]
export type Rarity = typeof RARITIES[number]
export type FeatureDuration = typeof FEATURE_DURATIONS[number]
export type RevocationPolicy = typeof REVOCATION_POLICIES[number]
export type Validation = typeof VALIDATIONS[number]
export type Frequency = typeof FREQUENCIES[number]
export type BadgeShape = typeof BADGE_SHAPES[number]

export type ProgramLevel = {
  code: string
  name: string
  description: string
  minXp: string
  color: string
  icon: string
  rarity: Rarity
  /** Achievements that must be earned (in addition to XP) to reach this level and every level above. */
  requires: string[]
}

export type ProgramAchievement = {
  code: string
  name: string
  description: string
  category: AchievementCategory
  icon: string
  color: string
  shape: BadgeShape
  rarity: Rarity
  xp: number
  /** DRAFT definitions are shown as "próximamente" and never evaluated. */
  status: 'ACTIVE' | 'DRAFT'
  draftReason?: string
  frequency: Frequency
  validation: Validation
  rule: RewardRule
  /** Features unlocked by this achievement. */
  unlocks: string[]
  /** The achievement is shown as LOCKED while this feature is not available to the store. */
  requiresFeature?: string
  /** One-time milestones keep the medal and XP after a later legitimate refund. */
  onEligibilityLoss: 'KEEP' | 'COMPENSATE'
}

export type ProgramFeature = {
  key: string
  name: string
  description: string
  icon: string
  lockedTitle: string
  lockedDescription: string
  actionLabel: string
  actionHref: string
  unlockedBy: string
  duration: FeatureDuration
  durationDays?: number
  revocation: RevocationPolicy
}

export type ProgramDefinition = {
  code: string
  name: string
  currency: 'COP'
  levels: ProgramLevel[]
  achievements: ProgramAchievement[]
  features: ProgramFeature[]
}

const CODE = /^[a-z][a-z0-9_.]{1,39}$/
const COLOR = /^#[a-f\d]{6}$/i
const XP = /^(0|[1-9]\d{0,17})$/
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T)

/** Rejects programs that reference unknown metrics, unknown achievements or inconsistent levels. */
export function validateProgram(input: unknown, metrics: ReadonlyMap<string, MetricDefinition>): ProgramDefinition {
  const fail = (reason: string): never => { throw new Error(`REWARDS_PROGRAM_INVALID:${reason}`) }

  if (!input || typeof input !== 'object') fail('ROOT')
  const p = input as ProgramDefinition

  if (!CODE.test(String(p.code)) || !text(p.name, 80) || p.currency !== 'COP') fail('HEADER')
  if (!Array.isArray(p.levels) || p.levels.length < 1 || p.levels.length > 20) fail('LEVELS')
  if (!Array.isArray(p.achievements) || p.achievements.length > 200) fail('ACHIEVEMENTS')
  if (!Array.isArray(p.features) || p.features.length > 50) fail('FEATURES')

  const achievementCodes = new Set<string>()

  for (const a of p.achievements) {
    if (!CODE.test(String(a.code)) || achievementCodes.has(a.code)) fail(`ACHIEVEMENT_CODE:${a?.code}`)
    achievementCodes.add(a.code)
    if (!text(a.name, 60) || !text(a.description, 200) || !oneOf(ACHIEVEMENT_CATEGORIES, a.category) || !text(a.icon, 40) ||
      !COLOR.test(String(a.color)) || !oneOf(BADGE_SHAPES, a.shape) || !oneOf(RARITIES, a.rarity) ||
      !Number.isSafeInteger(a.xp) || a.xp < 0 || a.xp > 100_000 || !oneOf(FREQUENCIES, a.frequency) || !oneOf(VALIDATIONS, a.validation) ||
      !(a.status === 'ACTIVE' || a.status === 'DRAFT') || !(a.onEligibilityLoss === 'KEEP' || a.onEligibilityLoss === 'COMPENSATE') ||
      !Array.isArray(a.unlocks)) fail(`ACHIEVEMENT:${a.code}`)
    if (a.status === 'ACTIVE') {
      // Only one-time lifetime milestones are evaluated by the achievement engine in this version.
      if (a.frequency !== 'ONCE') fail(`ACHIEVEMENT_FREQUENCY:${a.code}`)
      try { validateRewardRule(a.rule, metrics, ['lifetime']) } catch { fail(`ACHIEVEMENT_RULE:${a.code}`) }
    } else if (!text(a.draftReason, 200)) fail(`ACHIEVEMENT_DRAFT_REASON:${a.code}`)
  }

  const featureKeys = new Set<string>()

  for (const f of p.features) {
    if (!CODE.test(String(f.key)) || featureKeys.has(f.key)) fail(`FEATURE_KEY:${f?.key}`)
    featureKeys.add(f.key)
    if (!text(f.name, 60) || !text(f.description, 200) || !text(f.icon, 40) || !text(f.lockedTitle, 80) || !text(f.lockedDescription, 240) ||
      !text(f.actionLabel, 40) || typeof f.actionHref !== 'string' || !/^\/[a-z0-9/_-]*$/i.test(f.actionHref) ||
      !oneOf(FEATURE_DURATIONS, f.duration) || !oneOf(REVOCATION_POLICIES, f.revocation)) fail(`FEATURE:${f.key}`)
    const unlocker = p.achievements.find(a => a.code === f.unlockedBy)

    if (!unlocker || unlocker.status !== 'ACTIVE' || !unlocker.unlocks.includes(f.key)) fail(`FEATURE_UNLOCK:${f.key}`)
    if ((f.duration === 'TIME_LIMITED' || f.duration === 'CAMPAIGN_DURATION') && !(Number.isSafeInteger(f.durationDays) && (f.durationDays as number) > 0)) fail(`FEATURE_DURATION:${f.key}`)
  }
  for (const a of p.achievements) {
    for (const key of a.unlocks) if (!featureKeys.has(key)) fail(`ACHIEVEMENT_UNLOCK:${a.code}`)
    if (a.requiresFeature !== undefined && !featureKeys.has(a.requiresFeature)) fail(`ACHIEVEMENT_REQUIRES_FEATURE:${a.code}`)
  }

  const levelCodes = new Set<string>()
  const thresholds = new Set<string>()

  for (const l of p.levels) {
    if (!CODE.test(String(l.code)) || levelCodes.has(l.code) || !text(l.name, 40) || !text(l.description, 160) || !XP.test(String(l.minXp)) ||
      thresholds.has(l.minXp) || !COLOR.test(String(l.color)) || !text(l.icon, 40) || !oneOf(RARITIES, l.rarity) || !Array.isArray(l.requires)) fail(`LEVEL:${l?.code}`)
    for (const code of l.requires) {
      const required = p.achievements.find(a => a.code === code)

      if (!required || required.status !== 'ACTIVE') fail(`LEVEL_REQUIRES:${l.code}`)
    }
    levelCodes.add(l.code)
    thresholds.add(l.minXp)
  }
  if (!p.levels.some(l => l.minXp === '0' && l.requires.length === 0)) fail('LEVEL_BASE')

  return { ...p, levels: sortLevels(p.levels) }
}

export const sortLevels = (levels: readonly ProgramLevel[]): ProgramLevel[] =>
  [...levels].sort((a, b) => (BigInt(a.minXp) < BigInt(b.minXp) ? -1 : BigInt(a.minXp) > BigInt(b.minXp) ? 1 : 0))

export type LevelProjection = {
  current: ProgramLevel
  next: ProgramLevel | null
  /** XP still missing for the next level; null at the top. */
  remainingXp: string | null
  /** Achievements still missing for the next level. */
  missingRequirements: string[]
  /** 0..10000 basis points between the current and the next threshold. */
  progressBasisPoints: number
}

/**
 * A level is reached when its XP threshold is met and every prerequisite of that level and of all
 * levels below it is earned. XP from other challenges cannot skip a mandatory milestone.
 */
export function projectProgramLevel(levels: readonly ProgramLevel[], xp: string, earned: ReadonlySet<string>): LevelProjection {
  const sorted = sortLevels(levels)
  const balance = BigInt(xp)
  let index = 0
  const required = new Set<string>()

  for (let i = 0; i < sorted.length; i++) {
    sorted[i].requires.forEach(code => required.add(code))
    const satisfied = [...required].every(code => earned.has(code))

    if (BigInt(sorted[i].minXp) <= balance && satisfied) index = i
    else break
  }
  const current = sorted[index]
  const next = sorted[index + 1] ?? null

  if (!next) return { current, next, remainingXp: null, missingRequirements: [], progressBasisPoints: 10_000 }
  const span = BigInt(next.minXp) - BigInt(current.minXp)
  const done = balance - BigInt(current.minXp)
  const clamped = done < 0n ? 0n : done > span ? span : done
  const missing = new Set<string>()

  for (const level of sorted.slice(0, index + 2)) level.requires.forEach(code => { if (!earned.has(code)) missing.add(code) })

  return {
    current, next,
    remainingXp: (BigInt(next.minXp) > balance ? BigInt(next.minXp) - balance : 0n).toString(),
    missingRequirements: [...missing],
    progressBasisPoints: span > 0n ? Number((clamped * 10_000n) / span) : 10_000
  }
}

export const levelRank = (levels: readonly ProgramLevel[], code: string | null): number =>
  code === null ? -1 : sortLevels(levels).findIndex(level => level.code === code)
