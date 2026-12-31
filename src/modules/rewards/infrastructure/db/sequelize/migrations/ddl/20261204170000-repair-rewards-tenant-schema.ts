import { createHash } from 'node:crypto'
import {
 type DataType, DataTypes, type QueryInterface,QueryTypes, Transaction
} from 'sequelize'

type Column = {
  type: DataType
  legacyDefault?: string | number
  legacyValue?: string
}

/** Earlier SQLite installations recorded the Rewards migrations before these fields were included. */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  const db = qi.sequelize

  if (schema === 'public' || db.getDialect() !== 'sqlite') return

  const hash = createHash('sha256').update(schema).digest('hex').slice(0, 12)
  const table = (tableName: string) => ({ tableName, schema })
  const quotedTable = (tableName: string) => `"${(schema + '.' + tableName).replace(/"/g, '""')}"`

  await db.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    const options = { transaction }
    const addMissingColumns = async (tableName: string, columns: Record<string, Column>) => {
      const structure = await db.query<{ name: string }>('SELECT name FROM pragma_table_info(:table)', {
        ...options, replacements: { table: schema + '.' + tableName }, type: QueryTypes.SELECT
      })
      const existing = new Set(structure.map(column => column.name))
      const missing = Object.entries(columns).filter(([name]) => !existing.has(name))

      if (!missing.length) return
      const rows = await db.query(`SELECT 1 FROM ${quotedTable(tableName)} LIMIT 1`, { ...options, type: QueryTypes.SELECT })

      for (const [name, column] of missing) {
        await qi.addColumn(table(tableName), name, {
          type: column.type,
          allowNull: column.legacyDefault === undefined,
          ...(rows.length && column.legacyDefault !== undefined ? { defaultValue: column.legacyDefault } : {})
        }, options)
        if (rows.length && column.legacyValue) {
          await db.query(`UPDATE ${quotedTable(tableName)} SET "${name}" = ${column.legacyValue}`, options)
        }
      }
    }
    const ensureIndex = async (tableName: string, name: string, fields: string[], unique = false) => {
      const indexes = await qi.showIndex(table(tableName), options) as Array<{ name: string }>

      if (!indexes.some(index => index.name === name)) {
        await qi.addIndex(table(tableName), fields, { name, unique, transaction })
      }
    }
    // Historical requests have no original idempotency key or expected revision to recover.
    // Give each one a distinct synthetic key and use revision 0 outside the API's valid range.
    const legacyKey = { type: DataTypes.STRING(100), legacyDefault: '', legacyValue: '\'legacy:\' || "id"' }

    await addMissingColumns('rewards_challenges', {
      createKey: legacyKey,
      createFingerprint: { type: DataTypes.STRING(64), legacyDefault: '', legacyValue: 'lower(hex(randomblob(32)))' },
      updateToken: { type: DataTypes.STRING(36), legacyDefault: '', legacyValue: '"id"' }
    })
    await addMissingColumns('rewards_challenge_versions', {
      idempotencyKey: legacyKey,
      expectedRevision: { type: DataTypes.INTEGER, legacyDefault: 0 }
    })
    await addMissingColumns('rewards_redemption_catalog', {
      deactivatedAt: { type: DataTypes.STRING(24) },
      deactivatedBy: { type: DataTypes.STRING(100) }
    })
    await ensureIndex('rewards_challenges', `rwd_${hash}_create_key`, ['idStore', 'createKey'], true)
    await ensureIndex('rewards_challenge_versions', `rwd_${hash}_publish_key`, ['idStore', 'idempotencyKey'], true)
    await ensureIndex('rewards_xp_ledger', `rwp_${hash}_history`, ['idStore', 'createdAt', 'revision', 'id'])

    await qi.createTable(table('rewards_coin_grants'), {
      idStore: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      sourceId: { type: DataTypes.STRING(100), primaryKey: true, allowNull: false },
      amount: { type: DataTypes.INTEGER, allowNull: false },
      reason: { type: DataTypes.STRING(200), allowNull: false },
      requestedBy: { type: DataTypes.STRING(100), allowNull: false },
      requestedAt: { type: DataTypes.STRING(24), allowNull: false },
      approvedBy: { type: DataTypes.STRING(100), allowNull: true },
      approvedAt: { type: DataTypes.STRING(24), allowNull: true }
    }, options)
    await ensureIndex('rewards_coin_grants', `rww_${hash}_grant_history`, ['idStore', 'requestedAt', 'sourceId'])
  })
}

// The original migrations own this schema. Reverting this repair alone must preserve Rewards data.
export async function down (): Promise<void> {}
