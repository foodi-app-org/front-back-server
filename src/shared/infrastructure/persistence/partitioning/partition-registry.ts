import {
 ALL_PARTITION, isGranularity, isPartitionKey, type PartitionGranularity, partitionKeyOf, partitionRange, partitionSuffix
} from '@shared/domain/partitioning/partition-key'

import { assertIdentifier } from './partition-catalog'
import type { SqlPort } from './sql-port'

/**
 * The tenant's record of which partitions exist and since when each granularity applies.
 * It is the only source of physical partition names.
 *
 * Policy: before `activeFrom` (or with granularity NONE) every record belongs to the single
 * partition 'ALL'; from that instant on, to the partition of its period. Activating a granularity
 * therefore moves no data and stops no sale: the single partition simply stops receiving new
 * periods and keeps answering for everything before the activation instant.
 */
export const REGISTRY_TABLE = 'partition_registry'
export const POLICY_TABLE = 'partition_policy'

export type PartitionState = 'OPEN' | 'SEALED' | 'ARCHIVED'

export interface PartitionRecord {
  logicalTable: string
  partitionKey: string
  partitionGroup: string
  physicalName: string
  templateVersion: number
  state: PartitionState
  rangeStartUtc: string | null
  rangeEndUtc: string | null
  location: string | null
  createdAt: string
  sealedAt: string | null
  /** Rows and SHA-256 of the content when sealed; null while open. */
  rowCount: number | null
  contentHash: string | null
  /** Last time a sealed partition received a late record and went back to OPEN. */
  reopenedAt: string | null
}

/** Explicit columns of a PartitionRecord (never `SELECT *`). */
const RECORD_COLUMNS = ['logicalTable', 'partitionKey', 'partitionGroup', 'physicalName', 'templateVersion', 'state',
  'rangeStartUtc', 'rangeEndUtc', 'location', 'createdAt', 'sealedAt', 'rowCount', 'contentHash', 'reopenedAt']
  .map(column => `"${column}"`).join(', ')

export interface PartitionPolicy {
  granularity: PartitionGranularity
  activeFrom: Date | null
}

export class PartitionRegistryError extends Error {
  constructor (message: string, readonly code: string) {
    super(message)
    this.name = 'PartitionRegistryError'
  }
}

const PHYSICAL_NAME = /^[a-z][a-z0-9_]{1,40}_p_(all|\d{4}(_q[1-4]|_h[12])?)$/
const DEFAULT_POLICY: PartitionPolicy = { granularity: 'NONE', activeFrom: null }

export const physicalPartitionName = (logical: string, key: string): string => {
  const name = `${assertIdentifier(logical, 'Tabla lógica')}_p_${partitionSuffix(key)}`

  if (!PHYSICAL_NAME.test(name)) throw new PartitionRegistryError(`Nombre físico inválido: ${name}`, 'INVALID_PHYSICAL_NAME')

  return name
}

export const isPhysicalPartitionName = (name: string): boolean => PHYSICAL_NAME.test(name)

/** The key a record of this instant belongs to under a policy. */
export const keyUnderPolicy = (policy: PartitionPolicy, instant: Date): string => {
  if (policy.granularity === 'NONE' || !policy.activeFrom || instant.getTime() < policy.activeFrom.getTime()) return ALL_PARTITION

  return partitionKeyOf(instant, policy.granularity)
}

/** Range a partition answers for under a policy: 'ALL' ends where the granularity starts. */
export const rangeUnderPolicy = (policy: PartitionPolicy, key: string): { start: string | null, end: string | null } => {
  if (key === ALL_PARTITION) return { start: null, end: policy.granularity === 'NONE' ? null : policy.activeFrom?.toISOString() ?? null }
  const { start, end } = partitionRange(key)

  return { start: start?.toISOString() ?? null, end: end?.toISOString() ?? null }
}

export class PartitionRegistry {
  async policy (sql: SqlPort, group: string): Promise<PartitionPolicy> {
    const [row] = await sql.query<{ granularity: string, activeFromUtc: string | null }>(
      `SELECT "granularity", "activeFromUtc" FROM ${sql.table(POLICY_TABLE)} WHERE "partitionGroup" = :group`, { group })

    if (!row) return DEFAULT_POLICY
    if (!isGranularity(row.granularity)) throw new PartitionRegistryError(`Granularidad desconocida en la política de ${group}`, 'INVALID_POLICY')

    return { granularity: row.granularity, activeFrom: row.activeFromUtc ? new Date(row.activeFromUtc) : null }
  }

  /**
   * Turns period partitions on for a group from `activeFrom` onwards. Infrastructure-only: a
   * merchant never calls this. Only the first activation is supported for now; changing an
   * active granularity needs the consolidation procedure (ADR-P11).
   */
  async activate (sql: SqlPort, group: string, granularity: Exclude<PartitionGranularity, 'NONE'>, activeFrom: Date, now: Date = new Date()): Promise<void> {
    assertIdentifier(group, 'Grupo de partición')
    if (!isGranularity(granularity) || (granularity as PartitionGranularity) === 'NONE') throw new PartitionRegistryError('Granularidad inválida', 'INVALID_POLICY')
    if (Number.isNaN(activeFrom.getTime())) throw new PartitionRegistryError('Instante de activación inválido', 'INVALID_POLICY')
    const current = await this.policy(sql, group)

    if (current.granularity === granularity && current.activeFrom?.getTime() === activeFrom.getTime()) return
    if (current.granularity !== 'NONE') throw new PartitionRegistryError(`El grupo ${group} ya tiene particiones ${current.granularity}`, 'POLICY_ALREADY_ACTIVE')
    const from = activeFrom.toISOString()

    await sql.exec(
      `INSERT INTO ${sql.table(POLICY_TABLE)} ("partitionGroup", "granularity", "activeFromUtc", "updatedAt") VALUES (:group, :granularity, :from, :now)
       ON CONFLICT ("partitionGroup") DO UPDATE SET "granularity" = excluded."granularity", "activeFromUtc" = excluded."activeFromUtc", "updatedAt" = excluded."updatedAt"`,
      { group, granularity, from, now: now.toISOString() })
    // The single partition keeps everything before the activation instant, and says so.
    await sql.exec(`UPDATE ${sql.table(REGISTRY_TABLE)} SET "rangeEndUtc" = :from WHERE "partitionGroup" = :group AND "partitionKey" = :all`, { from, group, all: ALL_PARTITION })
  }

  async find (sql: SqlPort, logical: string, key: string): Promise<PartitionRecord | null> {
    if (!isPartitionKey(key)) throw new PartitionRegistryError(`Clave de partición inválida: ${String(key)}`, 'INVALID_KEY')
    const [row] = await sql.query<PartitionRecord>(
      `SELECT ${RECORD_COLUMNS} FROM ${sql.table(REGISTRY_TABLE)} WHERE "logicalTable" = :logical AND "partitionKey" = :key`, { logical, key })

    return row ?? null
  }

  async ofGroup (sql: SqlPort, group: string, key: string): Promise<PartitionRecord[]> {
    return sql.query<PartitionRecord>(
      `SELECT ${RECORD_COLUMNS} FROM ${sql.table(REGISTRY_TABLE)} WHERE "partitionGroup" = :group AND "partitionKey" = :key`, { group, key })
  }

  /** Every partition of a logical table, newest period first; the single partition last. */
  async list (sql: SqlPort, logical: string): Promise<PartitionRecord[]> {
    return sql.query<PartitionRecord>(
      `SELECT ${RECORD_COLUMNS} FROM ${sql.table(REGISTRY_TABLE)} WHERE "logicalTable" = :logical
       ORDER BY CASE WHEN "rangeStartUtc" IS NULL THEN 1 ELSE 0 END, "rangeStartUtc" DESC`, { logical })
  }

  /** Partitions whose range intersects [from, to); a null bound is open. */
  async intersecting (sql: SqlPort, logical: string, from: Date | null, to: Date | null): Promise<PartitionRecord[]> {
    return sql.query<PartitionRecord>(
      `SELECT ${RECORD_COLUMNS} FROM ${sql.table(REGISTRY_TABLE)} WHERE "logicalTable" = :logical
         AND (:to IS NULL OR "rangeStartUtc" IS NULL OR "rangeStartUtc" < :to)
         AND (:from IS NULL OR "rangeEndUtc" IS NULL OR "rangeEndUtc" > :from)
       ORDER BY CASE WHEN "rangeStartUtc" IS NULL THEN 1 ELSE 0 END, "rangeStartUtc" DESC`,
      { logical, from: from?.toISOString() ?? null, to: to?.toISOString() ?? null })
  }

  async all (sql: SqlPort): Promise<PartitionRecord[]> {
    return sql.query<PartitionRecord>(`SELECT ${RECORD_COLUMNS} FROM ${sql.table(REGISTRY_TABLE)} ORDER BY "partitionGroup", "logicalTable", "partitionKey"`)
  }

  async seal (sql: SqlPort, logical: string, key: string, facts: { rowCount: number, contentHash: string }, now: Date): Promise<void> {
    await sql.exec(`UPDATE ${sql.table(REGISTRY_TABLE)} SET "state" = 'SEALED', "sealedAt" = :now, "rowCount" = :rowCount, "contentHash" = :contentHash
      WHERE "logicalTable" = :logical AND "partitionKey" = :key AND "state" = 'OPEN'`, { now: now.toISOString(), ...facts, logical, key })
  }

  /** A late record reached a sealed partition: it stays usable, loses its seal and says when. */
  async reopen (sql: SqlPort, group: string, key: string, now: Date): Promise<void> {
    await sql.exec(`UPDATE ${sql.table(REGISTRY_TABLE)} SET "state" = 'OPEN', "sealedAt" = NULL, "rowCount" = NULL, "contentHash" = NULL, "reopenedAt" = :now
      WHERE "partitionGroup" = :group AND "partitionKey" = :key AND "state" = 'SEALED'`, { now: now.toISOString(), group, key })
  }

  async setTemplateVersion (sql: SqlPort, logical: string, key: string, version: number): Promise<void> {
    await sql.exec(`UPDATE ${sql.table(REGISTRY_TABLE)} SET "templateVersion" = :version WHERE "logicalTable" = :logical AND "partitionKey" = :key`, { version, logical, key })
  }

  async record (sql: SqlPort, entry: Omit<PartitionRecord, 'state' | 'location' | 'sealedAt' | 'rowCount' | 'contentHash' | 'reopenedAt'>): Promise<void> {
    await sql.exec(
      `INSERT INTO ${sql.table(REGISTRY_TABLE)} ("logicalTable", "partitionKey", "partitionGroup", "physicalName", "templateVersion", "state", "rangeStartUtc", "rangeEndUtc", "createdAt")
       VALUES (:logicalTable, :partitionKey, :partitionGroup, :physicalName, :templateVersion, 'OPEN', :rangeStartUtc, :rangeEndUtc, :createdAt)
       ON CONFLICT ("logicalTable", "partitionKey") DO NOTHING`, { ...entry })
  }
}
