import { createHash, randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { validateXp } from '../domain/experience'
import { validateRewardRule } from '../domain/rule-engine'
import { SALES_METRICS } from '../domain/sales-metrics'

export type RewardChallenge = { id: string; idStore: string; name: string; draftRule: string; draftXp: number; revision: number; publishedVersion: number; updateToken: string }
export type RewardChallengeVersion = { id: string; idStore: string; challengeId: string; version: number; name: string; rule: string; xp: number; idempotencyKey: string; expectedRevision: number; publishedBy: string; publishedAt: string }

function required(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('REWARDS_INVALID_INPUT')

  return value.trim()
}
function serialized(rule: unknown): string {
  validateRewardRule(rule, SALES_METRICS)
  const text = JSON.stringify(rule)

  if (text.length > 16000) throw new Error('REWARDS_INVALID_INPUT')

  return text
}
function validRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('REWARDS_INVALID_REVISION')

  return value
}

/** All access is scoped by the repository's authorized store, never by client input. */
export class RewardChallenges {
  constructor(private readonly repository: CashRepository, private readonly actorId: string) {
    required(repository.idStore, 36); required(actorId, 100)
  }

  private async load(tx: TransactionPort, id: string): Promise<RewardChallenge> {
    const rows = await tx.query<RewardChallenge>(`SELECT "id", "idStore", "name", "draftRule", "draftXp", "revision", "publishedVersion", "updateToken" FROM ${tx.table('rewards_challenges')} WHERE "idStore"=:store AND "id"=:id`, { store: this.repository.idStore, id })

    if (!rows[0]) throw new Error('REWARDS_CHALLENGE_NOT_FOUND')

    return rows[0]
  }

  async list(): Promise<RewardChallenge[]> {
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => tx.query<RewardChallenge>(`SELECT "id", "idStore", "name", "draftRule", "draftXp", "revision", "publishedVersion", "updateToken" FROM ${tx.table('rewards_challenges')} WHERE "idStore"=:store ORDER BY "updatedAt" DESC LIMIT 200`, { store: this.repository.idStore }))
  }

  async versions(id: string): Promise<RewardChallengeVersion[]> {
    id = required(id, 36)
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => {
      await this.load(tx, id)

      return tx.query<RewardChallengeVersion>(`SELECT * FROM ${tx.table('rewards_challenge_versions')} WHERE "idStore"=:store AND "challengeId"=:id ORDER BY "version" DESC LIMIT 200`, { store: this.repository.idStore, id })
    })
  }

  async publishedVersion(id: string, version: number): Promise<RewardChallengeVersion> {
    id = required(id, 36); validRevision(version)
    const read = this.repository.read?.bind(this.repository) ?? this.repository.transaction.bind(this.repository)

    return read(async tx => {
      const rows = await tx.query<RewardChallengeVersion>(`SELECT * FROM ${tx.table('rewards_challenge_versions')} WHERE "idStore"=:store AND "challengeId"=:id AND "version"=:version`, { store: this.repository.idStore, id, version })

      if (!rows[0]) throw new Error('REWARDS_VERSION_NOT_FOUND')

      return rows[0]
    })
  }

  async create(name: string, rule: unknown, idempotencyKey: string, xp = 0): Promise<RewardChallenge> {
    const normalized = required(name, 160), draftRule = serialized(rule), key = required(idempotencyKey, 100), id = randomUUID(), now = new Date().toISOString()

    validateXp(xp)
    const fingerprint = createHash('sha256').update(JSON.stringify(xp === 0 ? [normalized, draftRule, this.actorId] : [normalized, draftRule, this.actorId, xp])).digest('hex')

    return this.repository.transaction(async tx => {
      await tx.exec(`INSERT INTO ${tx.table('rewards_challenges')} ("id","idStore","name","draftRule","draftXp","revision","publishedVersion","updateToken","createdBy","updatedBy","createdAt","updatedAt","createKey","createFingerprint") VALUES (:id,:store,:name,:rule,:xp,1,0,:token,:actor,:actor,:now,:now,:key,:fingerprint) ON CONFLICT ("idStore","createKey") DO NOTHING`, { id, store: this.repository.idStore, name: normalized, rule: draftRule, xp, token: randomUUID(), actor: this.actorId, now, key, fingerprint })
      const rows = await tx.query<{ id: string; createFingerprint: string }>(`SELECT "id", "createFingerprint" FROM ${tx.table('rewards_challenges')} WHERE "idStore"=:store AND "createKey"=:key`, { store: this.repository.idStore, key })

      if (!rows[0] || rows[0].createFingerprint !== fingerprint) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

      return this.load(tx, rows[0].id)
    })
  }

  async update(id: string, expectedRevision: number, name: string, rule: unknown, xp?: number): Promise<RewardChallenge> {
    id = required(id, 36); validRevision(expectedRevision)
    if (xp !== undefined) validateXp(xp)
    const normalized = required(name, 160), draftRule = serialized(rule), now = new Date().toISOString(), token = randomUUID()

    return this.repository.transaction(async tx => {
      await tx.exec(`UPDATE ${tx.table('rewards_challenges')} SET "name"=:name,"draftRule"=:rule,"draftXp"=COALESCE(:xp,"draftXp"),"revision"="revision"+1,"updateToken"=:token,"updatedBy"=:actor,"updatedAt"=:now WHERE "idStore"=:store AND "id"=:id AND "revision"=:revision`, { store: this.repository.idStore, id, revision: expectedRevision, name: normalized, rule: draftRule, xp: xp ?? null, token, actor: this.actorId, now })
      const challenge = await this.load(tx, id)

      if (challenge.updateToken !== token) throw new Error('REWARDS_REVISION_CONFLICT')

      return challenge
    })
  }

  async publish(id: string, expectedRevision: number, idempotencyKey: string): Promise<RewardChallengeVersion> {
    id = required(id, 36); validRevision(expectedRevision); idempotencyKey = required(idempotencyKey, 100)
    const token = randomUUID(), now = new Date().toISOString()

    return this.repository.transaction(async tx => {
      const replay = async (): Promise<RewardChallengeVersion | null> => {
        const rows = await tx.query<RewardChallengeVersion>(`SELECT * FROM ${tx.table('rewards_challenge_versions')} WHERE "idStore"=:store AND "idempotencyKey"=:key`, { store: this.repository.idStore, key: idempotencyKey })
        const found = rows[0]

        if (!found) return null
        if (found.challengeId !== id || Number(found.expectedRevision) !== expectedRevision || found.publishedBy !== this.actorId) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

        return found
      }
      const existing = await replay()

      if (existing) return existing
      await tx.exec(`UPDATE ${tx.table('rewards_challenges')} SET "revision"="revision"+1,"publishedVersion"="publishedVersion"+1,"updateToken"=:token,"updatedBy"=:actor,"updatedAt"=:now WHERE "idStore"=:store AND "id"=:id AND "revision"=:revision`, { store: this.repository.idStore, id, revision: expectedRevision, token, actor: this.actorId, now })
      const challenge = await this.load(tx, id)

      if (challenge.updateToken !== token) {
        const existingAfterLock = await replay()

        if (existingAfterLock) return existingAfterLock
        throw new Error('REWARDS_REVISION_CONFLICT')
      }
      // Revalidate persisted data; corrupt or unsupported rules never become published.
      const rule: unknown = JSON.parse(challenge.draftRule)

      serialized(rule)
      validateXp(challenge.draftXp)
      const version: RewardChallengeVersion = { id: randomUUID(), idStore: this.repository.idStore, challengeId: id, version: Number(challenge.publishedVersion), name: challenge.name, rule: challenge.draftRule, xp: challenge.draftXp, idempotencyKey, expectedRevision, publishedBy: this.actorId, publishedAt: now }

      await tx.exec(`INSERT INTO ${tx.table('rewards_challenge_versions')} ("id","idStore","challengeId","version","name","rule","xp","idempotencyKey","expectedRevision","publishedBy","publishedAt") VALUES (:id,:idStore,:challengeId,:version,:name,:rule,:xp,:idempotencyKey,:expectedRevision,:publishedBy,:publishedAt) ON CONFLICT ("idStore","idempotencyKey") DO NOTHING`, version)
      const recorded = await replay()

      if (recorded?.id !== version.id) throw new Error('REWARDS_IDEMPOTENCY_CONFLICT')

      return version
    })
  }
}
