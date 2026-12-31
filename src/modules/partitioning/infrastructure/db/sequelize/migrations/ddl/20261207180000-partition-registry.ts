import type { QueryInterface } from 'sequelize'

/**
 * Per-tenant bookkeeping of partitions (ADR-P6, ADR-P8, ADR-P11):
 *  - partition_registry: which physical partition holds each logical table for each period.
 *  - partition_policy: since when a group of tables is split by period (no row = one partition).
 * Creates no partition: those appear only when a tenant writes its first record of a period.
 * Additive, tenant-scoped and idempotent.
 */
const REGISTRY = 'partition_registry'
const POLICY = 'partition_policy'

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sqlite = qi.sequelize.getDialect() === 'sqlite'
  const table = (name: string): string => (sqlite ? `"${schemaName}.${name}"` : `"${schemaName}"."${name}"`)
  const options = sqlite ? ' WITHOUT ROWID' : ''

  await qi.sequelize.query(`CREATE TABLE IF NOT EXISTS ${table(REGISTRY)} (
    "logicalTable" VARCHAR(64) NOT NULL,
    "partitionKey" VARCHAR(8) NOT NULL,
    "partitionGroup" VARCHAR(64) NOT NULL,
    "physicalName" VARCHAR(96) NOT NULL UNIQUE,
    "templateVersion" INTEGER NOT NULL CHECK ("templateVersion" > 0),
    "state" VARCHAR(10) NOT NULL CHECK ("state" IN ('OPEN','SEALED','ARCHIVED')),
    "rangeStartUtc" VARCHAR(24),
    "rangeEndUtc" VARCHAR(24),
    "location" VARCHAR(255),
    "createdAt" VARCHAR(24) NOT NULL,
    "sealedAt" VARCHAR(24),
    "rowCount" INTEGER,
    "contentHash" CHAR(64),
    "reopenedAt" VARCHAR(24),
    PRIMARY KEY ("logicalTable", "partitionKey")
  )${options}`)
  await qi.sequelize.query(`CREATE TABLE IF NOT EXISTS ${table(POLICY)} (
    "partitionGroup" VARCHAR(64) PRIMARY KEY NOT NULL,
    "granularity" VARCHAR(10) NOT NULL CHECK ("granularity" IN ('NONE','YEAR','SEMESTER','QUARTER')),
    "activeFromUtc" VARCHAR(24),
    "updatedAt" VARCHAR(24) NOT NULL
  )${options}`)
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const sqlite = qi.sequelize.getDialect() === 'sqlite'
  const table = (name: string): string => (sqlite ? `"${schemaName}.${name}"` : `"${schemaName}"."${name}"`)
  const [rows] = await qi.sequelize.query(`SELECT count(*) AS "n" FROM ${table(REGISTRY)}`) as [Array<{ n: number | string }>, unknown]

  // Dropping the registry while partitions exist would orphan their data.
  if (Number(rows[0]?.n ?? 0) > 0) throw new Error(`${schemaName}: hay particiones registradas; no se elimina el registro`)
  await qi.sequelize.query(`DROP TABLE IF EXISTS ${table(POLICY)}`)
  await qi.sequelize.query(`DROP TABLE IF EXISTS ${table(REGISTRY)}`)
}
