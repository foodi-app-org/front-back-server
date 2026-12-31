import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Central confirmation of the projected level, coin budgets, automatic credit campaigns
 * and external delivery of redemptions. Additive only: new tables and nullable columns.
 */
const TABLES = ['rewards_deliveries', 'rewards_campaign_grants', 'rewards_campaigns', 'rewards_budget_holds', 'rewards_budgets'] as const
const PROFILE_COLUMNS = ['confirmedLevel', 'confirmedXp', 'confirmedAt'] as const
const CATALOG_COLUMNS = ['fulfillment', 'providerSku'] as const

export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const t = (tableName: string) => ({ tableName, schema })
  const p = 'rwc_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const S = (n: number, allowNull = false) => ({ type: DataTypes.STRING(n), allowNull })
  const INT = (allowNull = false) => ({ type: DataTypes.INTEGER, allowNull })
  const key = (n: number) => ({ ...S(n), primaryKey: true })

  await qi.sequelize.transaction(async transaction => {
    await qi.addColumn(t('rewards_profiles'), 'confirmedLevel', S(40, true), { transaction })
    await qi.addColumn(t('rewards_profiles'), 'confirmedXp', S(20, true), { transaction })
    await qi.addColumn(t('rewards_profiles'), 'confirmedAt', S(24, true), { transaction })
    await qi.addColumn(t('rewards_redemption_catalog'), 'fulfillment', { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'MANUAL' }, { transaction })
    await qi.addColumn(t('rewards_redemption_catalog'), 'providerSku', S(80, true), { transaction })

    await qi.createTable(t('rewards_budgets'), {
      idStore: key(36), id: key(36), requestKey: S(100), name: S(120),
      capCoins: INT(), period: S(12), status: S(12),
      createdBy: S(100), createdAt: S(24), closedBy: S(100, true), closedAt: S(24, true)
    }, { transaction })
    await qi.addIndex(t('rewards_budgets'), ['idStore', 'requestKey'], { name: p + '_budget_key', unique: true, transaction })

    // One hold per budget and source; RESERVED/CONSUMED count against the cap, RELEASED/REVERSED do not.
    await qi.createTable(t('rewards_budget_holds'), {
      idStore: key(36), budgetId: key(36), sourceId: key(120),
      periodKey: S(7), amount: INT(), status: S(12),
      reservedAt: S(24), consumedAt: S(24, true), releasedAt: S(24, true), reason: S(200, true)
    }, { transaction })
    await qi.addIndex(t('rewards_budget_holds'), ['idStore', 'budgetId', 'periodKey', 'status'], { name: p + '_hold_usage', transaction })

    await qi.createTable(t('rewards_campaigns'), {
      idStore: key(36), id: key(36), requestKey: S(100), name: S(120),
      triggerKind: S(24), triggerRef: S(80), coins: INT(), budgetId: S(36),
      startsAt: S(24), endsAt: S(24, true), status: S(12),
      createdBy: S(100), createdAt: S(24), activatedBy: S(100, true), activatedAt: S(24, true),
      endedBy: S(100, true), endedAt: S(24, true)
    }, { transaction })
    await qi.addIndex(t('rewards_campaigns'), ['idStore', 'requestKey'], { name: p + '_campaign_key', unique: true, transaction })

    await qi.createTable(t('rewards_campaign_grants'), {
      idStore: key(36), campaignId: key(36), factKey: key(120),
      status: S(20), coins: INT(), reversedCoins: INT(), outstandingCoins: INT(),
      ledgerSourceId: S(120), createdAt: S(24), reversedAt: S(24, true), reason: S(200, true)
    }, { transaction })

    await qi.createTable(t('rewards_deliveries'), {
      idStore: key(36), redemptionId: key(36),
      provider: S(40), sku: S(80), status: S(12), attempts: INT(), nextAttemptAt: S(24),
      providerReference: S(120, true), lastError: S(120, true),
      createdAt: S(24), updatedAt: S(24), deliveredAt: S(24, true), reconciledAt: S(24, true)
    }, { transaction })
    await qi.addIndex(t('rewards_deliveries'), ['idStore', 'status', 'nextAttemptAt'], { name: p + '_delivery_due', transaction })
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  await qi.sequelize.transaction(async transaction => {
    for (const tableName of TABLES) await qi.dropTable({ tableName, schema }, { transaction })
    for (const column of CATALOG_COLUMNS) await qi.removeColumn({ tableName: 'rewards_redemption_catalog', schema }, column, { transaction })
    for (const column of PROFILE_COLUMNS) await qi.removeColumn({ tableName: 'rewards_profiles', schema }, column, { transaction })
  })
}
