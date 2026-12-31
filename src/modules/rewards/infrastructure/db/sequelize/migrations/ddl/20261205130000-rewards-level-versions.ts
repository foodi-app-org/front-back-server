import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

const tableFor = (schema: string) => ({ tableName: 'rewards_level_versions', schema })

export async function up(qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public' || qi.sequelize.getDialect() !== 'sqlite') return
  const table = tableFor(schema)
  const prefix = createHash('sha256').update(schema).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(table, {
      idStore: { type: DataTypes.STRING(36), allowNull: false, primaryKey: true },
      version: { type: DataTypes.INTEGER, allowNull: false, primaryKey: true },
      requestKey: { type: DataTypes.STRING(100), allowNull: false },
      levelsJson: { type: DataTypes.TEXT, allowNull: false },
      publishedBy: { type: DataTypes.STRING(100), allowNull: false },
      publishedAt: { type: DataTypes.STRING(24), allowNull: false }
    }, { transaction })
    await qi.sequelize.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "rwl_${prefix}_request" ON "${(schema + '.' + table.tableName).replace(/"/g, '""')}" ("idStore", "requestKey")`,
      { transaction }
    )
  })
}

export async function down(qi: QueryInterface, schema: string): Promise<void> {
  if (schema !== 'public' && qi.sequelize.getDialect() === 'sqlite') await qi.dropTable(tableFor(schema))
}
