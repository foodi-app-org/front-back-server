import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Eligibility of functional benefits, separate from historical medals (domain/eligibility.ts).
 * Additive only: nullable columns and an append-only transition log.
 *
 * Transition strategy: entitlements that exist when this runs were granted under the previous
 * rules; they are recorded as vested (policy 0) so no merchant loses an acquired benefit by this
 * deployment. Only grants issued afterwards follow ELIGIBILITY_POLICY_V1. A read-only audit
 * (rewards-audit) lists the legacy grants that would not have vested, for a business decision.
 */
const ENTITLEMENT_COLUMNS = ['policyVersion', 'vestedAt', 'backedSince', 'unbackedSince'] as const

export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const t = (tableName: string) => ({ tableName, schema })
  const quoted = (name: string) => `"${`${schema}.${name}`.replace(/"/g, '""')}"`
  const p = 'rwe_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const S = (n: number, allowNull = false) => ({ type: DataTypes.STRING(n), allowNull })

  await qi.sequelize.transaction(async transaction => {
    await qi.addColumn(t('rewards_entitlements'), 'policyVersion', { type: DataTypes.INTEGER, allowNull: true }, { transaction })
    await qi.addColumn(t('rewards_entitlements'), 'vestedAt', S(24, true), { transaction })
    await qi.addColumn(t('rewards_entitlements'), 'backedSince', S(24, true), { transaction })
    await qi.addColumn(t('rewards_entitlements'), 'unbackedSince', S(24, true), { transaction })
    // A medal stays as history; this marks when its rule stopped holding (e.g. its sale was refunded).
    await qi.addColumn(t('rewards_achievements'), 'unbackedSince', S(24, true), { transaction })

    await qi.createTable(t('rewards_entitlement_events'), {
      idStore: { ...S(36), primaryKey: true },
      featureKey: { ...S(40), primaryKey: true },
      seq: { type: DataTypes.INTEGER, allowNull: false, primaryKey: true },
      kind: S(24), fromState: S(16), toState: S(16), causeRef: S(120), actorId: S(100), occurredAt: S(24)
    }, { transaction })
    await qi.addIndex(t('rewards_entitlement_events'), ['idStore', 'occurredAt'], { name: p + '_events_at', transaction })

    await qi.sequelize.query(`UPDATE ${quoted('rewards_entitlements')}
      SET "policyVersion"=0,"vestedAt"="grantedAt","backedSince"="grantedAt"
      WHERE "vestedAt" IS NULL`, { transaction })
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const t = (tableName: string) => ({ tableName, schema })

  await qi.dropTable(t('rewards_entitlement_events'))
  await qi.removeColumn(t('rewards_achievements'), 'unbackedSince')
  for (const column of ENTITLEMENT_COLUMNS) await qi.removeColumn(t('rewards_entitlements'), column)
}
