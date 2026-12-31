import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const table = (tableName: string) => ({ tableName, schema })
  const prefix = 'rww_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const store = { type: DataTypes.STRING(36), allowNull: false }
  const id = { type: DataTypes.STRING(36), primaryKey: true, allowNull: false }
  const instant = { type: DataTypes.STRING(24), allowNull: false }
  const actor = { type: DataTypes.STRING(100), allowNull: false }

  await qi.sequelize.transaction(async transaction => {
    const options = { transaction }

    await qi.createTable(table('rewards_coin_wallets'), {
      idStore: { ...store, primaryKey: true },
      balance: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
    }, options)
    await qi.createTable(table('rewards_coin_ledger'), {
      id, idStore: store,
      type: { type: DataTypes.STRING(12), allowNull: false },
      sourceId: { type: DataTypes.STRING(100), allowNull: false },
      delta: { type: DataTypes.INTEGER, allowNull: false },
      actorId: actor,
      reason: { type: DataTypes.STRING(200), allowNull: true },
      createdAt: instant
    }, options)
    await qi.createTable(table('rewards_coin_grants'), {
      idStore: { ...store, primaryKey: true },
      sourceId: { type: DataTypes.STRING(100), primaryKey: true, allowNull: false },
      amount: { type: DataTypes.INTEGER, allowNull: false },
      reason: { type: DataTypes.STRING(200), allowNull: false },
      requestedBy: actor,
      requestedAt: instant,
      approvedBy: { ...actor, allowNull: true },
      approvedAt: { ...instant, allowNull: true }
    }, options)
    await qi.addIndex(table('rewards_coin_grants'), ['idStore', 'requestedAt', 'sourceId'], { name: prefix + '_grant_history', transaction })
    await qi.createTable(table('rewards_redemption_catalog'), {
      id, idStore: store,
      requestKey: { type: DataTypes.STRING(100), allowNull: false },
      name: { type: DataTypes.STRING(140), allowNull: false },
      cost: { type: DataTypes.INTEGER, allowNull: false },
      active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      deactivatedAt: { ...instant, allowNull: true },
      deactivatedBy: { ...actor, allowNull: true },
      actorId: actor,
      createdAt: instant
    }, options)
    await qi.createTable(table('rewards_redemptions'), {
      id, idStore: store,
      requestKey: { type: DataTypes.STRING(100), allowNull: false },
      rewardId: { type: DataTypes.STRING(36), allowNull: false },
      rewardName: { type: DataTypes.STRING(140), allowNull: false },
      cost: { type: DataTypes.INTEGER, allowNull: false },
      status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
      actorId: actor,
      createdAt: instant,
      resolvedBy: { ...actor, allowNull: true },
      resolvedAt: { ...instant, allowNull: true },
      resolutionReference: { type: DataTypes.STRING(100), allowNull: true }
    }, options)
    await qi.addIndex(table('rewards_coin_ledger'), ['idStore', 'type', 'sourceId'], { unique: true, name: prefix + '_ledger_source', transaction })
    await qi.addIndex(table('rewards_redemption_catalog'), ['idStore', 'requestKey'], { unique: true, name: prefix + '_catalog_key', transaction })
    await qi.addIndex(table('rewards_redemptions'), ['idStore', 'requestKey'], { unique: true, name: prefix + '_redemption_key', transaction })
    await qi.addIndex(table('rewards_redemptions'), ['idStore', 'createdAt', 'id'], { name: prefix + '_redemption_history', transaction })
  })
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  await qi.sequelize.transaction(async transaction => {
    for (const tableName of ['rewards_redemptions', 'rewards_redemption_catalog', 'rewards_coin_grants', 'rewards_coin_ledger', 'rewards_coin_wallets']) {
      await qi.dropTable({ tableName, schema }, { transaction })
    }
  })
}
