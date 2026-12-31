import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const table = { tableName: 'rewards_reconcile_jobs', schema }
  const prefix = 'rwj_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(table, {
      idStore: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      challengeId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      monthKey: { type: DataTypes.STRING(7), primaryKey: true, allowNull: false },
      dueAt: { type: DataTypes.STRING(24), allowNull: false },
      leaseId: { type: DataTypes.STRING(36), allowNull: true },
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      lastSuccessAt: { type: DataTypes.STRING(24), allowNull: true }
    }, { transaction })
    await qi.addIndex(table, ['idStore', 'dueAt', 'challengeId', 'monthKey'], { name: prefix + '_due', transaction })
  })
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema !== 'public' && qi.sequelize.getDialect() === 'sqlite') await qi.dropTable({ tableName: 'rewards_reconcile_jobs', schema })
}
