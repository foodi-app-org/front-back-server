import { randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
 ELIGIBILITY_POLICY_V1, type EligibilityState,eligibilityState, graceEndsAt, nextEligibility
} from '../domain/eligibility'
import { INSTAGRAM_FEATURE, withInstagramFeature } from '../domain/instagram-feature'
import {
 LIFETIME_METRICS, type LifetimeReadings,readLifetimeMetric
} from '../domain/lifetime-metrics'
import {
  levelRank, type ProgramAchievement, type ProgramDefinition, type ProgramFeature, type ProgramLevel,
projectProgramLevel, validateProgram
} from '../domain/program'
import { DEFAULT_PROGRAM_V1 } from '../domain/program-seed-v1'
import {
 evaluateRewardRule, type RewardRule, type RuleExplanation
} from '../domain/rule-engine'
import { readRewardsStanding, readRewardsXpBalance } from './progress'

export type BootstrapSource = 'NEW_STORE' | 'BACKFILL' | 'LAZY'
export type Confirmation = 'LOCAL' | 'CENTRAL' | 'GRANDFATHERED'
export type RevocationReason = 'FRAUD_CONFIRMED' | 'EXPLICIT_CONDITIONS' | 'ADMIN_REVIEW'
export type FeatureState = 'UNLOCKED' | 'LOCKED' | 'NOT_GATED' | 'REVOKED' | 'EXPIRED' | Exclude<EligibilityState, 'UNLOCKED'>

type ProfileRow = { programVersion: number; currentLevel: string; highestLevel: string; lastXp: string; metricsJson: string | null; metricsAt: string | null; factsFingerprint: string | null; confirmedLevel: string | null; confirmedXp: string | null; confirmedAt: string | null }
export type CentralLevel = { code: string; xp: string }
export type CentralStatus = { program: { version: number; definitionJson: string } | null; confirmed: string[]; level?: CentralLevel | null }
type AchievementRow = { code: string; programVersion: number; status: 'IN_PROGRESS' | 'EARNED' | 'REVOKED'; ruleJson: string; xp: number; startedAt: string; earnedAt: string | null; confirmation: Confirmation | null; confirmedAt: string | null; evidenceJson: string | null; revokedAt: string | null; unbackedSince?: string | null }
type EntitlementRow = { featureKey: string; status: 'ACTIVE' | 'REVOKED' | 'EXPIRED'; duration: string; revocation: string; source: string; sourceRef: string; programVersion: number; confirmation: Confirmation; grantedAt: string; expiresAt: string | null; revokedAt: string | null; revokedReason: string | null; policyVersion?: number | null; vestedAt?: string | null; backedSince?: string | null; unbackedSince?: string | null }

export type LevelTransitionRow = { seq: number; fromLevel: string | null; toLevel: string; fromXp: string; toXp: string; direction: string; reason: string; programVersion: number; occurredAt: string }
export type NotificationRow = { id: string; kind: string; causeKey: string; payloadJson: string; createdAt: string }

export type FeatureAccess = {
  key: string
  state: FeatureState
  feature: ProgramFeature | null
  entitlement: EntitlementRow | null
  /** When a benefit that lost its backing stops being usable (GRACE_PERIOD), ISO. */
  graceEndsAt?: string | null
}

export type EvaluationResult = { earned: string[]; revoked: string[]; levelChanged: boolean; level: string }

const ACHIEVEMENT_LEDGER = (code: string): string => `ach:${code}`.slice(0, 36)
const LIFETIME_PERIOD = 'lifetime'
const DAY_MS = 86_400_000

/** Evidence of earlier use that keeps WhatsApp and invitations available to existing merchants. */
export interface UsageEvidence { hasUsage(tx: TransactionPort, store: string): Promise<boolean> }

export class RewardsProgramService {
  constructor(
    private readonly repository: CashRepository,
    private readonly clock: () => Date = () => new Date()
  ) {}

  get store(): string { return this.repository.idStore }

  read<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.read ? this.repository.read(work) : this.repository.transaction(work)
  }

  write<T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.repository.transaction(work)
  }

  /* ----------------------------- program ----------------------------- */

  async latestProgram(tx: TransactionPort): Promise<{ version: number; definition: ProgramDefinition; publishedAt: string; source: string } | null> {
    const [row] = await tx.query<{ version: number; definitionJson: string; publishedAt: string; source: string }>(`
      SELECT "version","definitionJson","publishedAt","source" FROM ${tx.table('rewards_program_versions')}
      WHERE "idStore"=:store ORDER BY "version" DESC LIMIT 1`, { store: this.store })

    if (!row) return null

    return { version: Number(row.version), definition: validateProgram(JSON.parse(row.definitionJson), LIFETIME_METRICS), publishedAt: row.publishedAt, source: row.source }
  }

  async programVersion(tx: TransactionPort, version: number): Promise<ProgramDefinition> {
    const [row] = await tx.query<{ definitionJson: string }>(`SELECT "definitionJson" FROM ${tx.table('rewards_program_versions')}
      WHERE "idStore"=:store AND "version"=:version`, { store: this.store, version })

    if (!row) throw new Error('REWARDS_PROGRAM_NOT_FOUND')

    return JSON.parse(row.definitionJson) as ProgramDefinition
  }

  /**
   * Idempotent bootstrap: installs program v1 and the profile once. Safe to run from the tenant
   * migration of a new store, from the backfill of existing stores and lazily on first use.
   */
  async bootstrap(tx: TransactionPort, source: BootstrapSource, evidence?: UsageEvidence): Promise<boolean> {
    const now = this.clock().toISOString()

    await tx.exec(`INSERT INTO ${tx.table('rewards_program_versions')}
        ("idStore","version","programCode","definitionJson","source","requestKey","publishedBy","publishedAt")
      VALUES (:store,1,:code,:definition,'SEED','seed:v1','system:rewards-bootstrap',:now)
      ON CONFLICT DO NOTHING`, { store: this.store, code: DEFAULT_PROGRAM_V1.code, definition: JSON.stringify(DEFAULT_PROGRAM_V1), now })
    const program = await this.latestProgram(tx)

    if (!program) throw new Error('REWARDS_PROGRAM_NOT_FOUND')
    const existing = await tx.query(`SELECT "idStore" FROM ${tx.table('rewards_profiles')} WHERE "idStore"=:store`, { store: this.store })

    if (!existing.length) {
      const base = program.definition.levels[0]
      const xp = await readRewardsXpBalance(tx, this.store)

      await tx.exec(`INSERT INTO ${tx.table('rewards_profiles')}
          ("idStore","programCode","programVersion","currentLevel","highestLevel","lastXp","bootstrapSource","createdAt","updatedAt")
        VALUES (:store,:code,:version,:level,:level,:xp,:source,:now,:now)`, {
        store: this.store, code: program.definition.code, version: program.version, level: base.code, xp, source, now
      })
    }
    // Grandfathering is decided only by the backfill migration (never lazily, so a new store's first
    // order cannot grandfather it). It does not depend on the profile row: if a lazy bootstrap won the
    // race against the migration, the acquired rights are still granted here. Grants never overwrite.
    if (source === 'BACKFILL' && evidence && await evidence.hasUsage(tx, this.store)) {
      for (const feature of program.definition.features) {
        await this.grant(tx, feature, program.version, 'GRANDFATHERED', 'migration:20261205170100', 'GRANDFATHERED', now)
      }
    }

    return !existing.length
  }

  /**
   * Adds the Instagram feature to the latest program as a new version and grants it to a store whose
   * first sale is already recognized. Runs inside the caller's transaction and only once per store:
   * a later program that drops the feature on purpose is not changed back.
   */
  async installInstagramFeature(tx: TransactionPort): Promise<void> {
    await this.bootstrap(tx, 'LAZY')
    const requestKey = 'seed:instagram-feature'
    const done = await tx.query(`SELECT "version" FROM ${tx.table('rewards_program_versions')} WHERE "idStore"=:store AND "requestKey"=:requestKey`, { store: this.store, requestKey })
    const latest = await this.latestProgram(tx)

    if (done.length || !latest) return
    const definition = validateProgram(withInstagramFeature(latest.definition), LIFETIME_METRICS)
    const feature = definition.features.find(f => f.key === INSTAGRAM_FEATURE.key)

    if (!feature) return
    const now = this.clock().toISOString()
    let version = latest.version

    if (!latest.definition.features.some(f => f.key === feature.key)) {
      version += 1
      await tx.exec(`INSERT INTO ${tx.table('rewards_program_versions')}
          ("idStore","version","programCode","definitionJson","source","requestKey","publishedBy","publishedAt")
        VALUES (:store,:version,:code,:definition,'SEED',:requestKey,'system:rewards-bootstrap',:now)`, {
        store: this.store, version, code: definition.code, definition: JSON.stringify(definition), requestKey, now
      })
      await this.recordTransition(tx, { reason: 'PROGRAM_VERSION', causeRef: `program:${version}`, actorId: 'system:rewards-bootstrap' })
    }
    const [medal] = await tx.query<{ confirmation: Confirmation | null }>(`SELECT "confirmation" FROM ${tx.table('rewards_achievements')}
      WHERE "idStore"=:store AND "code"=:code AND "status"='EARNED'`, { store: this.store, code: feature.unlockedBy })

    if (medal) await this.grant(tx, feature, version, 'ACHIEVEMENT', feature.unlockedBy, medal.confirmation ?? 'LOCAL', now)
  }

  /** Bootstraps lazily (write) only when the profile is missing; otherwise it never takes the write lock. */
  async ready(): Promise<void> {
    const present = await this.read(async tx => (await tx.query(`SELECT "idStore" FROM ${tx.table('rewards_profiles')} WHERE "idStore"=:store`, { store: this.store })).length > 0)

    if (!present) await this.repository.transaction(tx => this.bootstrap(tx, 'LAZY'))
  }

  private async ensure(tx: TransactionPort): Promise<{ profile: ProfileRow; program: { version: number; definition: ProgramDefinition; publishedAt: string; source: string } }> {
    await this.bootstrap(tx, 'LAZY')

    return this.state(tx)
  }

  private async state(tx: TransactionPort): Promise<{ profile: ProfileRow; program: { version: number; definition: ProgramDefinition; publishedAt: string; source: string } }> {
    const [profile] = await tx.query<ProfileRow>(`SELECT "programVersion","currentLevel","highestLevel","lastXp","metricsJson","metricsAt","factsFingerprint","confirmedLevel","confirmedXp","confirmedAt"
      FROM ${tx.table('rewards_profiles')} WHERE "idStore"=:store`, { store: this.store })
    const program = await this.latestProgram(tx)

    if (!profile || !program) throw new Error('REWARDS_PROFILE_MISSING')

    return { profile, program }
  }

  /* --------------------------- entitlements -------------------------- */

  private async grant(tx: TransactionPort, feature: ProgramFeature, programVersion: number, source: string, sourceRef: string, confirmation: Confirmation, now: string): Promise<boolean> {
    const days = feature.duration === 'TIME_LIMITED' || feature.duration === 'CAMPAIGN_DURATION' ? feature.durationDays ?? null : null
    const expiresAt = days ? new Date(Date.parse(now) + days * DAY_MS).toISOString() : null
    const before = await tx.query(`SELECT "featureKey" FROM ${tx.table('rewards_entitlements')} WHERE "idStore"=:store AND "featureKey"=:key`, { store: this.store, key: feature.key })

    if (before.length) return false // never overwrite an earlier grant or an administrative revocation
    await tx.exec(`INSERT INTO ${tx.table('rewards_entitlements')}
        ("idStore","featureKey","status","duration","revocation","source","sourceRef","programVersion","confirmation","grantedAt","expiresAt",
         "policyVersion","vestedAt","backedSince")
      VALUES (:store,:key,'ACTIVE',:duration,:revocation,:source,:sourceRef,:version,:confirmation,:now,:expiresAt,:policy,:vestedAt,:now)`, {
      store: this.store, key: feature.key, duration: feature.duration, revocation: feature.revocation,
      source, sourceRef, version: programVersion, confirmation, now, expiresAt,
      // Existing merchants keep their benefits; achievement grants start provisional (eligibility policy).
      policy: ELIGIBILITY_POLICY_V1.version, vestedAt: source === 'GRANDFATHERED' ? now : null
    })
    await this.recordEligibilityEvent(tx, feature.key, 'GRANTED', 'LOCKED', source === 'GRANDFATHERED' ? 'UNLOCKED' : 'PROVISIONAL', `${source}:${sourceRef}`, 'system:rewards', now)

    return true
  }

  async featureAccess(tx: TransactionPort, key: string): Promise<FeatureAccess> {
    const program = await this.latestProgram(tx)
    const feature = program?.definition.features.find(f => f.key === key) ?? null
    const [entitlement] = await tx.query<EntitlementRow>(`SELECT * FROM ${tx.table('rewards_entitlements')} WHERE "idStore"=:store AND "featureKey"=:key`, { store: this.store, key })

    if (!feature && !entitlement) return { key, state: 'NOT_GATED', feature: null, entitlement: null }
    if (!entitlement) return { key, state: 'LOCKED', feature, entitlement: null }
    if (entitlement.status === 'REVOKED') return { key, state: 'REVOKED', feature, entitlement }
    if (entitlement.status === 'EXPIRED' || (entitlement.expiresAt && entitlement.expiresAt <= this.clock().toISOString())) return { key, state: 'EXPIRED', feature, entitlement }
    if (entitlement.duration === 'WHILE_LEVEL_ACTIVE' && entitlement.source === 'ACHIEVEMENT') {
      const [row] = await tx.query<{ status: string }>(`SELECT "status" FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store AND "code"=:code`, { store: this.store, code: entitlement.sourceRef })

      if (row?.status !== 'EARNED') return { key, state: 'LOCKED', feature, entitlement }
    }
    const eligibility = eligibilityState(eligibilitySnapshot(entitlement), this.clock())

    if (eligibility === 'UNLOCKED') return { key, state: 'UNLOCKED', feature, entitlement }
    const graceEnds = entitlement.unbackedSince ? new Date(graceEndsAt(entitlement.unbackedSince)).toISOString() : null

    return { key, state: eligibility, feature, entitlement, graceEndsAt: graceEnds }
  }

  /** Administrative revocation, constrained by the revocation policy stored with the right. */
  async revokeEntitlement(key: string, actorId: string, reason: RevocationReason): Promise<boolean> {
    const allowed: Record<string, RevocationReason[]> = {
      FRAUD_ONLY: ['FRAUD_CONFIRMED'],
      EXPLICIT_CONDITIONS: ['FRAUD_CONFIRMED', 'EXPLICIT_CONDITIONS'],
      ADMIN_REVIEW: ['FRAUD_CONFIRMED', 'EXPLICIT_CONDITIONS', 'ADMIN_REVIEW'],
      NOT_ON_LEVEL_DROP: ['FRAUD_CONFIRMED', 'EXPLICIT_CONDITIONS', 'ADMIN_REVIEW'],
      AUTOMATIC: ['FRAUD_CONFIRMED', 'EXPLICIT_CONDITIONS', 'ADMIN_REVIEW']
    }

    return this.repository.transaction(async tx => {
      const [row] = await tx.query<EntitlementRow>(`SELECT * FROM ${tx.table('rewards_entitlements')} WHERE "idStore"=:store AND "featureKey"=:key`, { store: this.store, key })

      if (!row) throw new Error('REWARDS_ENTITLEMENT_NOT_FOUND')
      if (row.status === 'REVOKED') return true
      if (!(allowed[row.revocation] ?? []).includes(reason)) throw new Error('REWARDS_REVOCATION_NOT_ALLOWED')
      await tx.exec(`UPDATE ${tx.table('rewards_entitlements')} SET "status"='REVOKED',"revokedAt"=:now,"revokedBy"=:actorId,"revokedReason"=:reason
        WHERE "idStore"=:store AND "featureKey"=:key`, { store: this.store, key, actorId, reason, now: this.clock().toISOString() })

      return true
    })
  }

  /* ---------------------------- evaluation --------------------------- */

  /**
   * Evaluates every active achievement against server-side readings in ONE write transaction.
   * A milestone is earned at most once: the XP entry, medal, rights and notifications share
   * the same transaction and are protected by unique keys, so retries and replays are no-ops.
   */
  async evaluate(readings: LifetimeReadings, options: { fingerprint?: string; actorId?: string; confirmation?: Confirmation; correlationId?: string } = {}): Promise<EvaluationResult> {
    return this.repository.transaction(async tx => {
      const now = this.clock().toISOString()
      const { program } = await this.ensure(tx)
      const rows = new Map((await tx.query<AchievementRow>(`SELECT * FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store`, { store: this.store })).map(r => [r.code, r]))
      const earned: string[] = []
      const revoked: string[] = []
      const actorId = options.actorId ?? 'system:rewards-achievements'
      const confirmation = options.confirmation ?? 'LOCAL'
      // Whether each achievement's rule holds now: the backing of medals and of the benefits they unlocked.
      const backing = new Map<string, boolean>()
      const backingChanged: string[] = []

      for (const def of program.definition.achievements) {
        if (def.status !== 'ACTIVE') continue
        const row = rows.get(def.code)
        // A started achievement keeps the rule it started with; a new version cannot raise its target silently.
        const rule: RewardRule = row ? JSON.parse(row.ruleJson) as RewardRule : def.rule
        const result = evaluateRewardRule(rule, LIFETIME_METRICS, c => readLifetimeMetric(readings, c), ['lifetime'])

        if (result.matched === null) continue
        backing.set(def.code, result.matched)
        if (row?.status === 'EARNED') {
          // A kept medal is history; record whether its facts still support it (campaigns and audits read this).
          if (def.onEligibilityLoss !== 'COMPENSATE' && Boolean(row.unbackedSince) === result.matched) {
            backingChanged.push(def.code)
            await tx.exec(`UPDATE ${tx.table('rewards_achievements')} SET "unbackedSince"=:since WHERE "idStore"=:store AND "code"=:code`,
              { store: this.store, code: def.code, since: result.matched ? null : now })
          }
          if (!result.matched && def.onEligibilityLoss === 'COMPENSATE') {
            await this.revokeAchievement(tx, def, row, program.version, actorId, now)
            revoked.push(def.code)
          } else if (confirmation === 'CENTRAL' && result.matched && row.confirmation !== 'CENTRAL') {
            await tx.exec(`UPDATE ${tx.table('rewards_achievements')} SET "confirmation"='CENTRAL',"confirmedAt"=:now WHERE "idStore"=:store AND "code"=:code`, { store: this.store, code: def.code, now })
          }
          continue
        }
        if (row?.status === 'REVOKED') continue
        const version = row?.programVersion ?? program.version

        if (!result.matched) {
          if (!row && progressed(result.explanation)) {
            await tx.exec(`INSERT INTO ${tx.table('rewards_achievements')} ("idStore","code","programVersion","status","ruleJson","xp","startedAt")
              VALUES (:store,:code,:version,'IN_PROGRESS',:rule,:xp,:now) ON CONFLICT DO NOTHING`,
            { store: this.store, code: def.code, version, rule: JSON.stringify(def.rule), xp: def.xp, now })
          }
          continue
        }
        const xp = row ? Number(row.xp) : def.xp

        await tx.exec(`INSERT INTO ${tx.table('rewards_achievements')}
            ("idStore","code","programVersion","status","ruleJson","xp","startedAt","earnedAt","confirmation","confirmedAt","evidenceJson")
          VALUES (:store,:code,:version,'EARNED',:rule,:xp,:now,:now,:confirmation,:confirmedAt,:evidence)
          ON CONFLICT ("idStore","code") DO UPDATE SET "status"='EARNED',"earnedAt"=:now,"confirmation"=:confirmation,
            "confirmedAt"=:confirmedAt,"evidenceJson"=:evidence`, {
          store: this.store, code: def.code, version, rule: JSON.stringify(rule), xp, now, confirmation,
          confirmedAt: confirmation === 'CENTRAL' ? now : null, evidence: JSON.stringify(result.explanation)
        })
        if (xp > 0) {
          await tx.exec(`INSERT INTO ${tx.table('rewards_xp_ledger')}
              ("id","idStore","challengeId","periodStart","revision","challengeVersion","delta","actorId","createdAt")
            VALUES (:id,:store,:ledger,:period,1,:version,:xp,:actorId,:now) ON CONFLICT DO NOTHING`, {
            id: randomUUID(), store: this.store, ledger: ACHIEVEMENT_LEDGER(def.code), period: LIFETIME_PERIOD, version, xp, actorId, now
          })
        }
        const unlocked: string[] = []

        for (const key of def.unlocks) {
          const feature = program.definition.features.find(f => f.key === key)

          if (feature && await this.grant(tx, feature, version, 'ACHIEVEMENT', def.code, confirmation, now)) unlocked.push(key)
        }
        await this.notify(tx, 'ACHIEVEMENT_EARNED', `achievement:${def.code}`, { code: def.code, name: def.name, xp, unlocked, icon: def.icon, color: def.color, shape: def.shape, rarity: def.rarity }, now)
        earned.push(def.code)
      }

      await this.reviewEligibility(tx, backing, readings, now, actorId)

      const transition = await this.recordTransition(tx, {
        reason: earned.length ? 'ACHIEVEMENT_EARNED' : revoked.length ? 'ACHIEVEMENT_REVOKED' : backingChanged.length ? 'BACKING_CHANGED' : 'XP_CHANGED',
        causeRef: earned[0] ? `achievement:${earned[0]}` : revoked[0] ? `revoked:${revoked[0]}` : backingChanged[0] ? `backing:${backingChanged[0]}` : 'evaluation',
        actorId, correlationId: options.correlationId
      })

      await tx.exec(`UPDATE ${tx.table('rewards_profiles')} SET "metricsJson"=:metrics,"metricsAt"=:now,"factsFingerprint"=COALESCE(:fingerprint,"factsFingerprint"),"updatedAt"=:now
        WHERE "idStore"=:store`, { store: this.store, now, fingerprint: options.fingerprint ?? null, metrics: JSON.stringify(Object.fromEntries(readings)) })

      return { earned, revoked, levelChanged: transition.changed, level: transition.level }
    })
  }

  /**
   * Re-checks the backing of every provisional benefit in the evaluation transaction. Transitions are
   * derived from facts and applied with a guarded update, so replays and concurrent evaluations add
   * nothing twice. Vested and grandfathered benefits are never touched by refunds.
   */
  private async reviewEligibility(tx: TransactionPort, backing: ReadonlyMap<string, boolean>, readings: LifetimeReadings, now: string, actorId: string): Promise<void> {
    const rows = await tx.query<EntitlementRow>(`SELECT * FROM ${tx.table('rewards_entitlements')}
      WHERE "idStore"=:store AND "status"='ACTIVE' AND "source"='ACHIEVEMENT' AND "vestedAt" IS NULL`, { store: this.store })
    const count = (key: string) => Number(readings.get(key)?.value ?? 0)
    const evidence = { effectiveSales: count('sales.effective.count'), activeDays: count('sales.active_days.count') }
    const at = new Date(now)

    for (const row of rows) {
      const current = eligibilitySnapshot(row)
      const next = nextEligibility(current, backing.get(row.sourceRef) ?? null, evidence, at)

      if (next.kind === 'NONE') continue
      const updated = { ...current, ...next.patch }

      // The evaluation runs in one IMMEDIATE transaction: concurrent evaluations serialize and the second sees NONE.
      await tx.exec(`UPDATE ${tx.table('rewards_entitlements')} SET "vestedAt"=:vestedAt,"backedSince"=:backedSince,"unbackedSince"=:unbackedSince
        WHERE "idStore"=:store AND "featureKey"=:key AND "vestedAt" IS NULL AND "unbackedSince" IS :prevUnbacked AND "backedSince" IS :prevBacked`, {
        store: this.store, key: row.featureKey, vestedAt: updated.vestedAt, backedSince: updated.backedSince, unbackedSince: updated.unbackedSince,
        prevUnbacked: current.unbackedSince, prevBacked: current.backedSince
      })
      const from = eligibilityState(current, at)
      const to = eligibilityState(updated, at)

      await this.recordEligibilityEvent(tx, row.featureKey, next.kind, from, to, `achievement:${row.sourceRef}`, actorId, now)
      if (next.kind === 'BACKING_LOST' || (next.kind === 'BACKING_RESTORED' && from !== 'PROVISIONAL')) {
        await this.notify(tx, 'BENEFIT_ADJUSTED', `eligibility:${row.featureKey}:${next.kind}:${now}`,
          { featureKey: row.featureKey, kind: next.kind, graceEndsAt: updated.unbackedSince ? new Date(graceEndsAt(updated.unbackedSince)).toISOString() : null }, now)
      }
    }
  }

  /** Append-only audit of benefit eligibility changes. */
  private async recordEligibilityEvent(tx: TransactionPort, key: string, kind: string, from: string, to: string, causeRef: string, actorId: string, now: string): Promise<void> {
    const [{ last }] = await tx.query<{ last: number | null }>(`SELECT MAX("seq") AS "last" FROM ${tx.table('rewards_entitlement_events')} WHERE "idStore"=:store AND "featureKey"=:key`, { store: this.store, key })

    await tx.exec(`INSERT INTO ${tx.table('rewards_entitlement_events')} ("idStore","featureKey","seq","kind","fromState","toState","causeRef","actorId","occurredAt")
      VALUES (:store,:key,:seq,:kind,:from,:to,:causeRef,:actorId,:now)`, {
      store: this.store, key, seq: Number(last ?? 0) + 1, kind: kind.slice(0, 24), from, to, causeRef: causeRef.slice(0, 120), actorId: actorId.slice(0, 100), now
    })
  }

  private async revokeAchievement(tx: TransactionPort, def: ProgramAchievement, row: AchievementRow, version: number, actorId: string, now: string): Promise<void> {
    await tx.exec(`UPDATE ${tx.table('rewards_achievements')} SET "status"='REVOKED',"revokedAt"=:now,"revokedReason"='ELIGIBILITY_LOST'
      WHERE "idStore"=:store AND "code"=:code`, { store: this.store, code: def.code, now })
    if (Number(row.xp) > 0) {
      await tx.exec(`INSERT INTO ${tx.table('rewards_xp_ledger')}
          ("id","idStore","challengeId","periodStart","revision","challengeVersion","delta","actorId","createdAt")
        VALUES (:id,:store,:ledger,:period,2,:version,:delta,:actorId,:now) ON CONFLICT DO NOTHING`, {
        id: randomUUID(), store: this.store, ledger: ACHIEVEMENT_LEDGER(def.code), period: LIFETIME_PERIOD, version, delta: -Number(row.xp), actorId, now
      })
    }
    await tx.exec(`UPDATE ${tx.table('rewards_entitlements')} SET "status"='REVOKED',"revokedAt"=:now,"revokedBy"=:actorId,"revokedReason"='ELIGIBILITY_LOST'
      WHERE "idStore"=:store AND "source"='ACHIEVEMENT' AND "sourceRef"=:code AND "revocation"='AUTOMATIC' AND "status"='ACTIVE'`,
    { store: this.store, code: def.code, now, actorId })
  }

  private async notify(tx: TransactionPort, kind: string, causeKey: string, payload: unknown, now: string): Promise<void> {
    await tx.exec(`INSERT INTO ${tx.table('rewards_notifications')} ("idStore","id","kind","causeKey","payloadJson","createdAt")
      VALUES (:store,:id,:kind,:causeKey,:payload,:now) ON CONFLICT DO NOTHING`,
    { store: this.store, id: randomUUID(), kind, causeKey, payload: JSON.stringify(payload), now })
  }

  /**
   * Persists a level transition only when the projected level differs from the stored one.
   * Reading the profile never writes; any write that changes XP, achievements or the program calls this.
   */
  async recordTransition(tx: TransactionPort, cause: { reason: string; causeRef: string; actorId: string; correlationId?: string }): Promise<{ changed: boolean; level: string }> {
    const now = this.clock().toISOString()
    const { profile, program } = await this.ensure(tx)
    // The current level follows current commercial standing; the highest level reached stays as history.
    const { xp, backed } = await readRewardsStanding(tx, this.store)
    const projection = projectProgramLevel(program.definition.levels, xp, backed)
    const level = projection.current.code

    if (level === profile.currentLevel && xp === profile.lastXp && program.version === Number(profile.programVersion)) return { changed: false, level }
    const levels = program.definition.levels
    const up = levelRank(levels, level) > levelRank(levels, profile.currentLevel)
    const highest = levelRank(levels, level) > levelRank(levels, profile.highestLevel) || levelRank(levels, profile.highestLevel) < 0 ? level : profile.highestLevel

    if (level !== profile.currentLevel) {
      const [{ last }] = await tx.query<{ last: number | null }>(`SELECT MAX("seq") AS "last" FROM ${tx.table('rewards_level_history')} WHERE "idStore"=:store`, { store: this.store })

      await tx.exec(`INSERT INTO ${tx.table('rewards_level_history')}
          ("idStore","seq","fromLevel","toLevel","fromXp","toXp","direction","programVersion","reason","causeRef","correlationId","actorId","occurredAt")
        VALUES (:store,:seq,:from,:to,:fromXp,:toXp,:direction,:version,:reason,:causeRef,:correlationId,:actorId,:now)`, {
        store: this.store, seq: Number(last ?? 0) + 1, from: profile.currentLevel, to: level, fromXp: profile.lastXp, toXp: xp,
        direction: up ? 'UP' : 'DOWN', version: program.version, reason: cause.reason.slice(0, 40), causeRef: cause.causeRef.slice(0, 100),
        correlationId: (cause.correlationId ?? randomUUID()).slice(0, 64), actorId: cause.actorId.slice(0, 100), now
      })
      if (highest === level && highest !== profile.highestLevel) {
        const def = levels.find(l => l.code === level) as ProgramLevel

        await this.notify(tx, 'LEVEL_REACHED', `level:${level}`, { code: level, name: def.name, color: def.color, icon: def.icon }, now)
      }
    }
    await tx.exec(`UPDATE ${tx.table('rewards_profiles')} SET "currentLevel"=:level,"highestLevel"=:highest,"lastXp"=:xp,"programVersion"=:version,"updatedAt"=:now
      WHERE "idStore"=:store`, { store: this.store, level, highest, xp, version: program.version, now })

    return { changed: level !== profile.currentLevel, level }
  }

  /* ------------------------- central publication ------------------------- */

  async publish(input: unknown, expectedVersion: number, requestKey: string, actorId: string, source: 'OPERATOR' | 'CENTRAL' = 'OPERATOR'): Promise<number> {
    const definition = validateProgram(input, LIFETIME_METRICS)

    if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 100 || !Number.isSafeInteger(expectedVersion)) throw new Error('REWARDS_INVALID_INPUT')

    return this.repository.transaction(async tx => {
      await this.bootstrap(tx, 'LAZY')
      const [replay] = await tx.query<{ version: number; definitionJson: string }>(`SELECT "version","definitionJson" FROM ${tx.table('rewards_program_versions')}
        WHERE "idStore"=:store AND "requestKey"=:key`, { store: this.store, key: requestKey })

      if (replay) {
        if (replay.definitionJson !== JSON.stringify(definition)) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

        return Number(replay.version)
      }
      const latest = await this.latestProgram(tx)

      if (!latest || latest.version !== expectedVersion) throw new Error('REWARDS_PROGRAM_VERSION_CONFLICT')
      const version = latest.version + 1

      await tx.exec(`INSERT INTO ${tx.table('rewards_program_versions')}
          ("idStore","version","programCode","definitionJson","source","requestKey","publishedBy","publishedAt")
        VALUES (:store,:version,:code,:definition,:source,:key,:actorId,:now)`, {
        store: this.store, version, code: definition.code, definition: JSON.stringify(definition), source, key: requestKey, actorId, now: this.clock().toISOString()
      })
      await this.recordTransition(tx, { reason: 'PROGRAM_VERSION', causeRef: `program:${version}`, actorId })

      return version
    })
  }

  /**
   * Applies what the central authority confirmed for this store: a newer official program
   * (stored once per central version) and the achievements it validated with synchronized facts.
   * Local achievements are never created here; the local engine earns them from local facts.
   */
  async applyCentral(input: CentralStatus): Promise<{ programVersion: number | null; confirmed: number; level: string | null }> {
    const now = this.clock().toISOString()

    return this.repository.transaction(async tx => {
      await this.bootstrap(tx, 'LAZY')
      let programVersion: number | null = null

      if (input.program) {
        const definition = validateProgram(JSON.parse(input.program.definitionJson), LIFETIME_METRICS)
        const key = `central:${input.program.version}`
        const [seen] = await tx.query<{ version: number }>(`SELECT "version" FROM ${tx.table('rewards_program_versions')} WHERE "idStore"=:store AND "requestKey"=:key`, { store: this.store, key })
        const latest = await this.latestProgram(tx)
        // A central service still on the previous release sends the program without the Instagram feature
        // this installation already added: that is the same program, not a newer one.
        const same = [definition, withInstagramFeature(definition)].some(d => JSON.stringify(d) === JSON.stringify(latest?.definition))

        if (!seen && latest && !same) {
          programVersion = latest.version + 1
          await tx.exec(`INSERT INTO ${tx.table('rewards_program_versions')}
              ("idStore","version","programCode","definitionJson","source","requestKey","publishedBy","publishedAt")
            VALUES (:store,:version,:code,:definition,'CENTRAL',:key,'system:rewards-central',:now)`, {
            store: this.store, version: programVersion, code: definition.code, definition: JSON.stringify(definition), key, now
          })
          await this.recordTransition(tx, { reason: 'PROGRAM_VERSION', causeRef: key, actorId: 'system:rewards-central' })
        }
      }
      let confirmed = 0

      for (const code of input.confirmed.slice(0, 200)) {
        if (typeof code !== 'string' || code.length > 40) continue
        const rows = await tx.query(`SELECT "code" FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store AND "code"=:code AND "status"='EARNED' AND "confirmation"<>'CENTRAL'`, { store: this.store, code })

        if (!rows.length) continue
        await tx.exec(`UPDATE ${tx.table('rewards_achievements')} SET "confirmation"='CENTRAL',"confirmedAt"=:now WHERE "idStore"=:store AND "code"=:code`, { store: this.store, code, now })
        await tx.exec(`UPDATE ${tx.table('rewards_entitlements')} SET "confirmation"='CENTRAL' WHERE "idStore"=:store AND "source"='ACHIEVEMENT' AND "sourceRef"=:code AND "confirmation"='LOCAL'`, { store: this.store, code })
        confirmed += 1
      }
      // The level the authority projects from synchronized facts. Shown as confirmed; the local
      // projection keeps driving the immediate experience and never waits for it.
      let level: string | null = null
      const central = input.level

      if (central && typeof central.code === 'string' && central.code.length <= 40 && typeof central.xp === 'string' && /^-?\d{1,18}$/.test(central.xp)) {
        const { program } = await this.state(tx)

        if (program.definition.levels.some(l => l.code === central.code)) {
          await tx.exec(`UPDATE ${tx.table('rewards_profiles')} SET "confirmedLevel"=:code,"confirmedXp"=:xp,"confirmedAt"=:now
            WHERE "idStore"=:store AND ("confirmedLevel" IS NULL OR "confirmedLevel"<>:code OR "confirmedXp"<>:xp)`, { store: this.store, code: central.code, xp: central.xp, now })
          level = central.code
        }
      }

      return { programVersion, confirmed, level }
    })
  }

  /** What the authority exposes to an installation: latest program and centrally confirmed achievements. */
  async centralStatus(tx: TransactionPort): Promise<CentralStatus> {
    const program = await this.latestProgram(tx)
    const rows = await tx.query<{ code: string }>(`SELECT "code" FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store AND "status"='EARNED' AND "confirmation"='CENTRAL' ORDER BY "code"`, { store: this.store })
    let level: CentralLevel | null = null

    if (program) {
      const { xp, backed } = await readRewardsStanding(tx, this.store)

      level = { code: projectProgramLevel(program.definition.levels, xp, new Set(rows.map(r => r.code).filter(c => backed.has(c)))).current.code, xp }
    }

    return { program: program ? { version: program.version, definitionJson: JSON.stringify(program.definition) } : null, confirmed: rows.map(r => r.code), level }
  }

  /** Impact of a candidate definition on the active store, without writing anything. */
  async preview(input: unknown): Promise<{ currentLevel: string; projectedLevel: string; xp: string; newAchievements: string[]; removedAchievements: string[] }> {
    const definition = validateProgram(input, LIFETIME_METRICS)

    return this.read(async tx => {
      const program = await this.latestProgram(tx)
      const { xp, backed: earned } = await readRewardsStanding(tx, this.store)
      const current = program ? projectProgramLevel(program.definition.levels, xp, earned).current.code : definition.levels[0].code
      const before = new Set(program?.definition.achievements.map(a => a.code) ?? [])
      const after = new Set(definition.achievements.map(a => a.code))

      return {
        currentLevel: current, projectedLevel: projectProgramLevel(definition.levels, xp, earned).current.code, xp,
        newAchievements: [...after].filter(c => !before.has(c)), removedAchievements: [...before].filter(c => !after.has(c))
      }
    })
  }

  /* ------------------------------ reading ------------------------------ */

  async acknowledge(id: string, actorId: string): Promise<boolean> {
    if (typeof id !== 'string' || id.length > 36) throw new Error('REWARDS_INVALID_INPUT')

    return this.repository.transaction(async tx => {
      const rows = await tx.query(`SELECT "id" FROM ${tx.table('rewards_notifications')} WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id })

      if (!rows.length) throw new Error('REWARDS_NOTIFICATION_NOT_FOUND')
      await tx.exec(`UPDATE ${tx.table('rewards_notifications')} SET "acknowledgedAt"=COALESCE("acknowledgedAt",:now),"acknowledgedBy"=COALESCE("acknowledgedBy",:actorId)
        WHERE "idStore"=:store AND "id"=:id`, { store: this.store, id, actorId, now: this.clock().toISOString() })

      return true
    })
  }

  /** Read-only view; call ready() first. */
  async snapshot(tx: TransactionPort) {
    const { profile, program } = await this.state(tx)
    const standing = await readRewardsStanding(tx, this.store)
    const xp = standing.xp
    const achievements = await tx.query<AchievementRow>(`SELECT * FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store`, { store: this.store })
    const entitlements = await tx.query<EntitlementRow>(`SELECT * FROM ${tx.table('rewards_entitlements')} WHERE "idStore"=:store`, { store: this.store })
    const history = await tx.query<LevelTransitionRow>(`SELECT "seq","fromLevel","toLevel","fromXp","toXp","direction","reason","programVersion","occurredAt" FROM ${tx.table('rewards_level_history')} WHERE "idStore"=:store ORDER BY "seq" DESC LIMIT 20`, { store: this.store })
    const notifications = await tx.query<NotificationRow>(`SELECT "id","kind","causeKey","payloadJson","createdAt" FROM ${tx.table('rewards_notifications')}
      WHERE "idStore"=:store AND "acknowledgedAt" IS NULL ORDER BY "createdAt","id" LIMIT 20`, { store: this.store })
    const features: FeatureAccess[] = []

    for (const feature of program.definition.features) features.push(await this.featureAccess(tx, feature.key))

    return { profile, program, xp, standing, achievements, entitlements, history, notifications, features }
  }
}

function progressed(explanation: RuleExplanation): boolean {
  if (explanation.kind === 'condition') return explanation.actual !== null && BigInt(explanation.actual) > 0n

  return explanation.children.some(progressed)
}

const eligibilitySnapshot = (row: EntitlementRow) => ({
  vestedAt: row.vestedAt ?? null, backedSince: row.backedSince ?? null, unbackedSince: row.unbackedSince ?? null
})
