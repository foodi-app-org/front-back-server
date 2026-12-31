import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Local outbox (installation side) and central inbox (authority side) for Rewards sale facts.
 * Every tenant receives both groups of tables; each process only writes the side it runs.
 */
const TABLES = [
  'rewards_synced_sales', 'rewards_sync_inbox', 'rewards_sync_installations',
  'rewards_sync_cursor', 'rewards_sync_outbox', 'rewards_sync_sale_state'
] as const

export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const t = (tableName: string) => ({ tableName, schema })
  const p = 'rws_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const S = (n: number, allowNull = false) => ({ type: DataTypes.STRING(n), allowNull })
  const INT = (allowNull = false) => ({ type: DataTypes.INTEGER, allowNull })
  const TEXT = (allowNull = false) => ({ type: DataTypes.TEXT, allowNull })

  await qi.sequelize.transaction(async transaction => {
    // Installation side.
    await qi.createTable(t('rewards_sync_sale_state'), {
      idStore: { ...S(36), primaryKey: true }, saleId: { ...S(64), primaryKey: true },
      factsHash: S(64), seq: INT(), capturedAt: S(24)
    }, { transaction })
    await qi.createTable(t('rewards_sync_outbox'), {
      idStore: { ...S(36), primaryKey: true }, seq: { ...INT(), primaryKey: true },
      eventId: S(36), saleId: S(64), envelope: TEXT(), createdAt: S(24),
      attempts: { ...INT(), defaultValue: 0 }, nextAttemptAt: S(24),
      ackedAt: S(24, true), ackStatus: S(16, true), lastError: S(120, true)
    }, { transaction })
    await qi.addIndex(t('rewards_sync_outbox'), ['eventId'], { name: p + '_out_event', unique: true, transaction })
    await qi.addIndex(t('rewards_sync_outbox'), ['idStore', 'ackedAt', 'seq'], { name: p + '_out_pending', transaction })
    await qi.createTable(t('rewards_sync_cursor'), {
      idStore: { ...S(36), primaryKey: true },
      coverageFrom: S(24), backfillThrough: S(24), capturedThrough: S(24, true), updatedAt: S(24)
    }, { transaction })

    // Authority side.
    await qi.createTable(t('rewards_sync_installations'), {
      idStore: { ...S(36), primaryKey: true }, installationId: { ...S(36), primaryKey: true },
      label: S(80), tokenHash: S(64), status: S(16), createdBy: S(100), createdAt: S(24),
      revokedBy: S(100, true), revokedAt: S(24, true),
      coverageFrom: S(24, true), watermark: S(24, true), lastSeenAt: S(24, true)
    }, { transaction })
    await qi.createTable(t('rewards_sync_inbox'), {
      idStore: { ...S(36), primaryKey: true }, installationId: { ...S(36), primaryKey: true }, eventId: { ...S(64), primaryKey: true },
      aggregateId: S(64, true), aggregateVersion: INT(true), type: S(40, true), schemaVersion: INT(true),
      status: S(16), reason: S(60, true), envelope: TEXT(), receivedAt: S(24)
    }, { transaction })
    await qi.addIndex(t('rewards_sync_inbox'), ['idStore', 'installationId', 'aggregateId', 'aggregateVersion'], {
      name: p + '_in_business', unique: true, transaction
    })
    await qi.addIndex(t('rewards_sync_inbox'), ['idStore', 'status', 'receivedAt'], { name: p + '_in_status', transaction })
    await qi.createTable(t('rewards_synced_sales'), {
      idStore: { ...S(36), primaryKey: true }, saleId: { ...S(64), primaryKey: true },
      installationId: S(36), aggregateVersion: INT(), saleCreatedAt: S(24), orderState: INT(),
      factsJson: TEXT(), eventId: S(64), receivedAt: S(24)
    }, { transaction })
    await qi.addIndex(t('rewards_synced_sales'), ['idStore', 'saleCreatedAt'], { name: p + '_sales_created', transaction })
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  for (const tableName of TABLES) await qi.dropTable({ tableName, schema })
}
