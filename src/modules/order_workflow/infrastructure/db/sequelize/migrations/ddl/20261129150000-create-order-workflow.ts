import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/** Store-defined workflow for internal order statuses. Additive and tenant-scoped. */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const workflows = { tableName: 'order_workflows', schema: schemaName }
  const transitions = { tableName: 'order_workflow_transitions', schema: schemaName }
  const locks = { tableName: 'order_workflow_locks', schema: schemaName }
  const ix = 'owf_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(workflows, {
      idStore: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      updatedBy: { type: DataTypes.STRING(100), allowNull: true },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    }, { transaction })
    await qi.createTable(transitions, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      fromStatusId: { type: DataTypes.STRING(36), allowNull: false },
      toStatusId: { type: DataTypes.STRING(36), allowNull: false }
    }, { transaction })
    await qi.createTable(locks, {
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      statusId: { type: DataTypes.STRING(36), allowNull: false }
    }, { transaction })
    await qi.addIndex(transitions, ['idStore', 'fromStatusId', 'toStatusId'], { unique: true, name: `${ix}_transition`, transaction })
    await qi.addIndex(locks, ['idStore', 'statusId'], { unique: true, name: `${ix}_lock`, transaction })
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const tableName of ['order_workflow_locks', 'order_workflow_transitions', 'order_workflows']) {
    await qi.dropTable({ tableName, schema: schemaName })
  }
}
