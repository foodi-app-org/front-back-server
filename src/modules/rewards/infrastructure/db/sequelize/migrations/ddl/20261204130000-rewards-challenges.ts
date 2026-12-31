import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/** Tenant-scoped challenge configuration; published versions are append-only. */
export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const challenges = { tableName: 'rewards_challenges', schema }
  const versions = { tableName: 'rewards_challenge_versions', schema }
  const prefix = `rwd_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}`

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(challenges, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      name: { type: DataTypes.STRING(160), allowNull: false },
      createKey: { type: DataTypes.STRING(100), allowNull: false },
      createFingerprint: { type: DataTypes.STRING(64), allowNull: false },
      draftRule: { type: DataTypes.TEXT, allowNull: false },
      revision: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      updateToken: { type: DataTypes.STRING(36), allowNull: false },
      publishedVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      createdBy: { type: DataTypes.STRING(100), allowNull: false },
      updatedBy: { type: DataTypes.STRING(100), allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    }, { transaction })
    await qi.createTable(versions, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      challengeId: { type: DataTypes.STRING(36), allowNull: false },
      version: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.STRING(160), allowNull: false },
      rule: { type: DataTypes.TEXT, allowNull: false },
      idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
      expectedRevision: { type: DataTypes.INTEGER, allowNull: false },
      publishedBy: { type: DataTypes.STRING(100), allowNull: false },
      publishedAt: { type: DataTypes.DATE, allowNull: false }
    }, { transaction })
    await qi.addIndex(versions, ['idStore', 'challengeId', 'version'], { name: `${prefix}_version`, unique: true, transaction })
    await qi.addIndex(versions, ['idStore', 'idempotencyKey'], { name: `${prefix}_publish_key`, unique: true, transaction })
    await qi.addIndex(challenges, ['idStore', 'createKey'], { name: `${prefix}_create_key`, unique: true, transaction })
    await qi.addIndex(challenges, ['idStore', 'updatedAt'], { name: `${prefix}_updated`, transaction })
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  await qi.sequelize.transaction(async transaction => {
    await qi.dropTable({ tableName: 'rewards_challenge_versions', schema }, { transaction })
    await qi.dropTable({ tableName: 'rewards_challenges', schema }, { transaction })
  })
}
