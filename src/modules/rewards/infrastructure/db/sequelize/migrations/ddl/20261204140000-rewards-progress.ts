import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const table = (tableName: string) => ({ tableName, schema })
  const prefix = 'rwp_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    const options = { transaction }
    const xp = { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }

    await qi.addColumn(table('rewards_challenges'), 'draftXp', xp, options)
    await qi.addColumn(table('rewards_challenge_versions'), 'xp', xp, options)
    await qi.createTable(table('rewards_challenge_progress'), {
      idStore: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      challengeId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      periodStart: { type: DataTypes.STRING(24), primaryKey: true, allowNull: false },
      evaluatedAt: { type: DataTypes.STRING(24), allowNull: true },
      challengeVersion: { type: DataTypes.INTEGER, allowNull: true },
      matched: { type: DataTypes.BOOLEAN, allowNull: true },
      explanation: { type: DataTypes.TEXT, allowNull: true },
      xp: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      ledgerRevision: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
    }, options)
    await qi.createTable(table('rewards_xp_ledger'), {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      challengeId: { type: DataTypes.STRING(36), allowNull: false },
      periodStart: { type: DataTypes.STRING(24), allowNull: false },
      revision: { type: DataTypes.INTEGER, allowNull: false },
      challengeVersion: { type: DataTypes.INTEGER, allowNull: false },
      delta: { type: DataTypes.INTEGER, allowNull: false },
      actorId: { type: DataTypes.STRING(100), allowNull: false },
      createdAt: { type: DataTypes.STRING(24), allowNull: false }
    }, options)
    await qi.addIndex(table('rewards_xp_ledger'), ['idStore', 'challengeId', 'periodStart', 'revision'], {
      name: prefix + '_revision', unique: true, transaction
    })
    await qi.addIndex(table('rewards_xp_ledger'), ['idStore', 'createdAt', 'revision', 'id'], {
      name: prefix + '_history', transaction
    })
  })
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  await qi.sequelize.transaction(async transaction => {
    await qi.dropTable({ tableName: 'rewards_xp_ledger', schema }, { transaction })
    await qi.dropTable({ tableName: 'rewards_challenge_progress', schema }, { transaction })
    await qi.removeColumn({ tableName: 'rewards_challenge_versions', schema }, 'xp', { transaction })
    await qi.removeColumn({ tableName: 'rewards_challenges', schema }, 'draftXp', { transaction })
  })
}
