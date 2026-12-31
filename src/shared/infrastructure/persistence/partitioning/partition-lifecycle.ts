import { createHash } from 'node:crypto'

import { ALL_PARTITION } from '@shared/domain/partitioning/partition-key'

import type { PartitionCatalog } from './partition-catalog'
import {
 type PartitionRecord, PartitionRegistry, physicalPartitionName
} from './partition-registry'
import type { PartitionRouter } from './partition-router'
import type { SqlPort } from './sql-port'

/**
 * Lifecycle of partitions (ADR-P8, ADR-P11). Every operation is idempotent and works per partition,
 * so an interruption (power cut, closed app) is resumed by simply running it again: nothing depends
 * on a scheduler or on the application staying on.
 *
 *  - upgradeTemplates: brings partitions created with an older template to the current one.
 *  - sealClosedPeriods: a period that ended more than `graceDays` ago gets its row count and a
 *    SHA-256 of its content recorded and stops being OPEN. Sealing is technical: refunds, reprints,
 *    audits and reconciliation keep reading it; a late record reopens it (see PartitionRouter).
 *  - verify: recomputes the facts of a sealed partition and compares them.
 *
 * Templates use ordinary rowid tables: content is hashed in rowid order, in batches.
 */
export interface PartitionIssue {
  logicalTable: string
  partitionKey: string
  code: 'CONTENT_CHANGED' | 'ROW_COUNT_CHANGED' | 'MISSING_TABLE'
  detail: string
}

const BATCH = 5_000

export class PartitionLifecycle {
  constructor (
    private readonly catalog: PartitionCatalog,
    private readonly router: PartitionRouter,
    private readonly registry: PartitionRegistry = new PartitionRegistry()
  ) {}

  /** Applies missing template steps. Each partition is upgraded on the port given (one transaction per call is advised). */
  async upgradeTemplates (sql: SqlPort): Promise<Array<{ logicalTable: string, partitionKey: string, from: number, to: number }>> {
    const upgraded: Array<{ logicalTable: string, partitionKey: string, from: number, to: number }> = []

    for (const record of await this.registry.all(sql)) {
      // Another catalog (a module not loaded in this process) owns that group: not ours to touch.
      if (!this.catalog.has(record.partitionGroup)) continue
      const group = this.catalog.group(record.partitionGroup)
      const table = group.tables.find(candidate => candidate.name === record.logicalTable)

      if (!table || record.templateVersion >= group.templateVersion) continue
      const names = this.router.names(sql, group, table.name, record.partitionKey)

      for (let version = record.templateVersion + 1; version <= group.templateVersion; version++) {
        for (const statement of table.upgrades?.[version]?.(names) ?? []) await sql.exec(statement)
        // Recorded step by step: an interruption resumes from the next version.
        await this.registry.setTemplateVersion(sql, table.name, record.partitionKey, version)
      }
      upgraded.push({ logicalTable: table.name, partitionKey: record.partitionKey, from: record.templateVersion, to: group.templateVersion })
    }
    upgraded.push(...await this.createMissingTables(sql))

    return upgraded
  }

  /**
   * A table added to a group after a partition was created (v4: sale_cost_line) does not exist in
   * that partition: create it with the current template and register it with the range of its
   * siblings. Archived partitions are left alone. Idempotent (`IF NOT EXISTS` + registry check).
   */
  private async createMissingTables (sql: SqlPort): Promise<Array<{ logicalTable: string, partitionKey: string, from: number, to: number }>> {
    const created: Array<{ logicalTable: string, partitionKey: string, from: number, to: number }> = []
    const byPartition = new Map<string, PartitionRecord[]>()

    for (const record of await this.registry.all(sql)) {
      if (!this.catalog.has(record.partitionGroup)) continue
      const key = `${record.partitionGroup}|${record.partitionKey}`

      byPartition.set(key, [...byPartition.get(key) ?? [], record])
    }
    for (const records of byPartition.values()) {
      const [head] = records
      const group = this.catalog.group(head.partitionGroup)

      if (records.some(record => record.state === 'ARCHIVED')) continue
      const have = new Set(records.map(record => record.logicalTable))

      for (const table of group.tables) {
        if (have.has(table.name)) continue
        const names = this.router.names(sql, group, table.name, head.partitionKey)

        for (const statement of table.create(names)) await sql.exec(statement)
        await this.registry.record(sql, {
          logicalTable: table.name, partitionKey: head.partitionKey, partitionGroup: group.name, physicalName: physicalPartitionName(table.name, head.partitionKey),
          templateVersion: group.templateVersion, rangeStartUtc: head.rangeStartUtc, rangeEndUtc: head.rangeEndUtc, createdAt: new Date().toISOString()
        })
        created.push({ logicalTable: table.name, partitionKey: head.partitionKey, from: 0, to: group.templateVersion })
      }
    }

    return created
  }

  async sealClosedPeriods (sql: SqlPort, now: Date, graceDays = 15): Promise<string[]> {
    const limit = now.getTime() - graceDays * 24 * 60 * 60_000
    const sealed: string[] = []

    for (const record of await this.registry.all(sql)) {
      if (!this.catalog.has(record.partitionGroup)) continue
      if (record.state !== 'OPEN' || record.partitionKey === ALL_PARTITION || !record.rangeEndUtc) continue
      if (new Date(record.rangeEndUtc).getTime() > limit) continue
      await this.registry.seal(sql, record.logicalTable, record.partitionKey, await this.facts(sql, record), now)
      sealed.push(`${record.logicalTable}@${record.partitionKey}`)
    }

    return sealed
  }

  async verify (sql: SqlPort): Promise<PartitionIssue[]> {
    const issues: PartitionIssue[] = []

    for (const record of await this.registry.all(sql)) {
      if (!this.catalog.has(record.partitionGroup) || record.state !== 'SEALED') continue
      let facts: { rowCount: number, contentHash: string }

      try {
        facts = await this.facts(sql, record)
      } catch (error) {
        issues.push({ logicalTable: record.logicalTable, partitionKey: record.partitionKey, code: 'MISSING_TABLE', detail: error instanceof Error ? error.message : String(error) })
        continue
      }
      if (facts.rowCount !== Number(record.rowCount)) {
        issues.push({ logicalTable: record.logicalTable, partitionKey: record.partitionKey, code: 'ROW_COUNT_CHANGED', detail: `${String(record.rowCount)} → ${facts.rowCount}` })
      } else if (facts.contentHash !== record.contentHash) {
        issues.push({ logicalTable: record.logicalTable, partitionKey: record.partitionKey, code: 'CONTENT_CHANGED', detail: 'el contenido no coincide con el sello' })
      }
    }

    return issues
  }

  private async facts (sql: SqlPort, record: PartitionRecord): Promise<{ rowCount: number, contentHash: string }> {
    const table = await this.router.forKey(sql, record.logicalTable, record.partitionKey)
    const hash = createHash('sha256')
    let rowCount = 0
    let last = -Infinity

    for (;;) {
      const rows = await sql.query<Record<string, unknown>>(`SELECT rowid AS "__rowid", * FROM ${table} WHERE rowid > :last ORDER BY rowid LIMIT ${BATCH}`, { last: Number.isFinite(last) ? last : -1 })

      for (const row of rows) {
        last = Number(row.__rowid)
        hash.update(JSON.stringify(Object.entries(row)))
        hash.update('\n')
      }
      rowCount += rows.length
      if (rows.length < BATCH) break
    }

    return { rowCount, contentHash: hash.digest('hex') }
  }
}
