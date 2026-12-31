import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/** Append-only notes on a sale, with who wrote each one. Additive and tenant-scoped. */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const notes = { tableName: 'order_notes', schema: schemaName }
  const ix = 'ono_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(notes, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      pCodeRef: { type: DataTypes.STRING(100), allowNull: false },
      body: { type: DataTypes.STRING(240), allowNull: false },
      authorId: { type: DataTypes.STRING(36), allowNull: false },
      authorName: { type: DataTypes.STRING(160), allowNull: false },
      requestId: { type: DataTypes.STRING(64), allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false }
    }, { transaction })
    await qi.addIndex(notes, ['requestId'], { unique: true, name: `${ix}_request`, transaction })
    await qi.addIndex(notes, ['pCodeRef', 'createdAt'], { name: `${ix}_order`, transaction })
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.dropTable({ tableName: 'order_notes', schema: schemaName })
}
