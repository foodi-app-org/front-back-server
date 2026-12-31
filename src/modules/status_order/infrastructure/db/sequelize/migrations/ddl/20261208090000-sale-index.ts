import type { QueryInterface } from 'sequelize'

import { saleBoardIndexSql, saleMovedIndexSql } from '../../../../persistence/sale-board.query'

/**
 * `sale_index`: one row per sale of the tenant, outside the partitions (ADR-P3).
 *  - Global uniqueness of the sale id and business reference across every partition.
 *  - Where the sale lives (`partitionKey`, `saleNo` inside that partition).
 *  - The ONLY copy of what changes after the sale: status, board column, line state, update time.
 *  - Immutable copies needed to list and filter sales without touching partitions (date, channel,
 *    table, net total). Written once, in the sale's transaction; financial reports never read them.
 * Additive, tenant-scoped and idempotent.
 */
const TABLE = 'sale_index'

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sqlite = qi.sequelize.getDialect() === 'sqlite'
  const table = sqlite ? `"${schemaName}.${TABLE}"` : `"${schemaName}"."${TABLE}"`
  const index = (suffix: string): string => `six_${schemaName.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}_${suffix}`

  await qi.sequelize.query(`CREATE TABLE IF NOT EXISTS ${table} (
    "saleId" VARCHAR(36) NOT NULL PRIMARY KEY,
    "pCodeRef" VARCHAR(100) NOT NULL UNIQUE,
    "partitionKey" VARCHAR(8) NOT NULL,
    "saleNo" BIGINT NOT NULL,
    "createdAtMs" BIGINT NOT NULL,
    "channel" INTEGER NOT NULL DEFAULT 0,
    "tableId" VARCHAR(36),
    "netTotal" DECIMAL(14,2),
    "idStatus" VARCHAR(36) NOT NULL,
    "boardStatusId" VARCHAR(36),
    "pSState" VARCHAR(36) NOT NULL,
    "updatedAtMs" BIGINT NOT NULL
  )${sqlite ? ' WITHOUT ROWID' : ''}`)
  await qi.sequelize.query(`CREATE INDEX IF NOT EXISTS "${index('created')}" ON ${table} ("createdAtMs")`)
  await qi.sequelize.query(`CREATE INDEX IF NOT EXISTS "${index('status')}" ON ${table} ("idStatus", "createdAtMs")`)
  await qi.sequelize.query(`CREATE INDEX IF NOT EXISTS "${index('table')}" ON ${table} ("tableId", "createdAtMs")`)
  await qi.sequelize.query(`CREATE UNIQUE INDEX IF NOT EXISTS "${index('location')}" ON ${table} ("partitionKey", "saleNo")`)
  // Orders board (getSalesStoreBoard): a board column is one range, read in createdAt order.
  await qi.sequelize.query(saleBoardIndexSql(table, index('board')))
  await qi.sequelize.query(saleMovedIndexSql(table, index('moved')))
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sqlite = qi.sequelize.getDialect() === 'sqlite'
  const table = sqlite ? `"${schemaName}.${TABLE}"` : `"${schemaName}"."${TABLE}"`
  const [rows] = await qi.sequelize.query(`SELECT count(*) AS "n" FROM ${table}`) as [Array<{ n: number | string }>, unknown]

  if (Number(rows[0]?.n ?? 0) > 0) throw new Error(`${schemaName}: sale_index tiene ventas; no se elimina`)
  await qi.sequelize.query(`DROP TABLE IF EXISTS ${table}`)
}
