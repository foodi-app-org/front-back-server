/** @jest-environment node */
import { createHash } from 'node:crypto'

import { QueryTypes, Sequelize } from 'sequelize'

import { up as migrateChallenges } from './20261204130000-rewards-challenges'
import { up as migrateProgress } from './20261204140000-rewards-progress'
import { up as migrateWallet } from './20261204160000-rewards-wallet'
import { up as repair } from './20261204170000-repair-rewards-tenant-schema'

it('repairs an older Rewards schema and preserves historical drafts, versions and catalog items', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const qi = db.getQueryInterface()
  const schema = 'tenant_rewards_upgrade'
  const hash = createHash('sha256').update(schema).digest('hex').slice(0, 12)

  try {
    await migrateChallenges(qi, schema)
    await migrateProgress(qi, schema)
    await migrateWallet(qi, schema)
    await repair(qi, schema)

    // Reproduce the original schema for a tenant that recorded the earlier migrations.
    for (const name of [`rwd_${hash}_create_key`, `rwd_${hash}_publish_key`, `rwp_${hash}_history`]) {
      await db.query(`DROP INDEX "${name}"`)
    }
    for (const [tableName, columns] of [
      ['rewards_challenges', ['createKey', 'createFingerprint', 'updateToken']],
      ['rewards_challenge_versions', ['idempotencyKey', 'expectedRevision']],
      ['rewards_redemption_catalog', ['deactivatedAt', 'deactivatedBy']]
    ] as const) {
      for (const column of columns) await db.query(`ALTER TABLE "${schema}.${tableName}" DROP COLUMN "${column}"`)
    }
    await db.query(`DROP TABLE "${schema}.rewards_coin_grants"`)
    await db.query(`INSERT INTO "${schema}.rewards_challenges"
      VALUES ('draft-1','store','Reto','{}',4,1,'operator','operator','2026-12-01','2026-12-02',100)`)
    await db.query(`INSERT INTO "${schema}.rewards_challenge_versions"
      VALUES ('version-1','store','draft-1',1,'Reto','{}','operator','2026-12-01',100)`)
    await db.query(`INSERT INTO "${schema}.rewards_redemption_catalog"
      VALUES ('item-1','store','request','Premio',20,0,'operator','2026-12-01')`)

    await repair(qi, schema)
    await repair(qi, schema)
    const [draft] = await db.query<Record<string, unknown>>(`SELECT * FROM "${schema}.rewards_challenges"`, { type: QueryTypes.SELECT })
    const [version] = await db.query<Record<string, unknown>>(`SELECT * FROM "${schema}.rewards_challenge_versions"`, { type: QueryTypes.SELECT })
    const [item] = await db.query<Record<string, unknown>>(`SELECT * FROM "${schema}.rewards_redemption_catalog"`, { type: QueryTypes.SELECT })

    expect(draft).toMatchObject({ name: 'Reto', revision: 4, draftXp: 100, createKey: 'legacy:draft-1', updateToken: 'draft-1' })
    expect(draft.createFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(version).toMatchObject({ version: 1, xp: 100, idempotencyKey: 'legacy:version-1', expectedRevision: 0 })
    expect(item).toMatchObject({ id: 'item-1', active: 0, deactivatedAt: null, deactivatedBy: null })
    expect(await qi.showIndex({ tableName: 'rewards_challenges', schema })).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: `rwd_${hash}_create_key`, unique: true })])
    )
    expect(await qi.showIndex({ tableName: 'rewards_challenge_versions', schema })).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: `rwd_${hash}_publish_key`, unique: true })])
    )
    expect(await qi.showIndex({ tableName: 'rewards_coin_grants', schema })).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: `rww_${hash}_grant_history` })])
    )
  } finally {
    await db.close()
  }
})
