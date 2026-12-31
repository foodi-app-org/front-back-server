import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Default progression program: versioned definitions, merchant profile, earned achievements,
 * acquired feature entitlements, level transitions and persistent notifications.
 * Additive only; the bootstrap and backfill run in the DML migration 20261205170100.
 */
const TABLES = [
  'rewards_notifications', 'rewards_level_history', 'rewards_entitlements',
  'rewards_achievements', 'rewards_profiles', 'rewards_program_versions'
] as const

export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const t = (tableName: string) => ({ tableName, schema })
  const p = 'rwp_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const S = (n: number, allowNull = false) => ({ type: DataTypes.STRING(n), allowNull })
  const INT = (allowNull = false) => ({ type: DataTypes.INTEGER, allowNull })
  const TEXT = (allowNull = false) => ({ type: DataTypes.TEXT, allowNull })
  const key = (n: number) => ({ ...S(n), primaryKey: true })

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(t('rewards_program_versions'), {
      idStore: key(36), version: { ...INT(), primaryKey: true },
      programCode: S(40), definitionJson: TEXT(), source: S(16), requestKey: S(100),
      publishedBy: S(100), publishedAt: S(24)
    }, { transaction })
    await qi.addIndex(t('rewards_program_versions'), ['idStore', 'requestKey'], { name: p + '_prog_request', unique: true, transaction })

    await qi.createTable(t('rewards_profiles'), {
      idStore: key(36), programCode: S(40), programVersion: INT(),
      currentLevel: S(40), highestLevel: S(40), lastXp: S(20),
      bootstrapSource: S(16), metricsJson: TEXT(true), metricsAt: S(24, true), factsFingerprint: S(64, true),
      createdAt: S(24), updatedAt: S(24)
    }, { transaction })

    await qi.createTable(t('rewards_achievements'), {
      idStore: key(36), code: key(40),
      programVersion: INT(), status: S(16), ruleJson: TEXT(), xp: INT(),
      startedAt: S(24), earnedAt: S(24, true), confirmation: S(16, true), confirmedAt: S(24, true),
      evidenceJson: TEXT(true), revokedAt: S(24, true), revokedReason: S(60, true)
    }, { transaction })

    await qi.createTable(t('rewards_entitlements'), {
      idStore: key(36), featureKey: key(40),
      status: S(16), duration: S(24), revocation: S(24), source: S(16), sourceRef: S(60),
      programVersion: INT(), confirmation: S(16), grantedAt: S(24), expiresAt: S(24, true),
      revokedAt: S(24, true), revokedBy: S(100, true), revokedReason: S(120, true)
    }, { transaction })

    await qi.createTable(t('rewards_level_history'), {
      idStore: key(36), seq: { ...INT(), primaryKey: true },
      fromLevel: S(40, true), toLevel: S(40), fromXp: S(20), toXp: S(20), direction: S(8),
      programVersion: INT(), reason: S(40), causeRef: S(100), correlationId: S(64), actorId: S(100), occurredAt: S(24)
    }, { transaction })

    await qi.createTable(t('rewards_notifications'), {
      idStore: key(36), id: key(36),
      kind: S(32), causeKey: S(120), payloadJson: TEXT(), createdAt: S(24),
      acknowledgedAt: S(24, true), acknowledgedBy: S(100, true)
    }, { transaction })
    await qi.addIndex(t('rewards_notifications'), ['idStore', 'causeKey'], { name: p + '_notif_cause', unique: true, transaction })
    await qi.addIndex(t('rewards_notifications'), ['idStore', 'acknowledgedAt', 'createdAt'], { name: p + '_notif_pending', transaction })
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  for (const tableName of TABLES) await qi.dropTable({ tableName, schema })
}
