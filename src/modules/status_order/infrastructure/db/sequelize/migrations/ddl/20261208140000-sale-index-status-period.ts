import type { QueryInterface } from 'sequelize'

/**
 * Period reads by status, quarter by quarter (salesInRange: dashboard trend, sales indicators) need
 * the partition and the sale number of every concluded sale in a range. With ("idStatus",
 * "createdAtMs") alone each entry is checked against its row (random reads of the text primary
 * key): 416 k sales of a quarter, 2.6 s. Covering status, partition, date and number reads the
 * index only: 15 ms. Tenant-scoped and idempotent.
 */
const TABLE = 'sale_index'
const names = (qi: QueryInterface, schemaName: string): { table: string, index: string } => {
  const sqlite = qi.sequelize.getDialect() === 'sqlite'

  return {
    table: sqlite ? `"${schemaName}.${TABLE}"` : `"${schemaName}"."${TABLE}"`,
    index: `six_${schemaName.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}_status_period`
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const { table, index } = names(qi, schemaName)

  await qi.sequelize.query(`CREATE INDEX IF NOT EXISTS "${index}" ON ${table} ("idStatus", "partitionKey", "createdAtMs", "saleNo")`)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const { index } = names(qi, schemaName)

  await qi.sequelize.query(`DROP INDEX IF EXISTS "${index}"`)
}
