import type { PartitionCatalog } from './partition-catalog'
import { isPhysicalPartitionName, PartitionRegistry } from './partition-registry'
import type { SqlPort } from './sql-port'

/**
 * Consistency of the registry against the real schema, per tenant. Reports; never repairs.
 *  - REGISTERED_TABLE_MISSING: the registry points at a table that does not exist.
 *  - UNREGISTERED_PARTITION: a table named like a partition that the registry does not know.
 *  - TEMPLATE_BEHIND: created with an older template and not upgraded yet.
 *  - RANGE_OVERLAP: periods of one logical table that overlap (a missing period is normal: no
 *    records, no partition).
 *  - REOPENED: a sealed partition received a late record.
 */
export interface HealthFinding { code: string, logicalTable: string, partitionKey?: string, detail: string }

export class PartitionHealthCheck {
  constructor (private readonly catalog: PartitionCatalog, private readonly registry: PartitionRegistry = new PartitionRegistry()) {}

  async check (sql: SqlPort, existingTables: readonly string[]): Promise<HealthFinding[]> {
    const findings: HealthFinding[] = []
    const all = await this.registry.all(sql)
    // Groups of another catalog are not checked, but their tables are still registered ones.
    const records = all.filter(record => this.catalog.has(record.partitionGroup))
    const existing = new Set(existingTables)
    const registered = new Set(all.map(record => record.physicalName))

    for (const record of records) {
      if (!existing.has(record.physicalName)) findings.push({ code: 'REGISTERED_TABLE_MISSING', logicalTable: record.logicalTable, partitionKey: record.partitionKey, detail: record.physicalName })
      const group = this.catalog.all().find(candidate => candidate.name === record.partitionGroup)

      if (group && record.templateVersion < group.templateVersion) {
        findings.push({ code: 'TEMPLATE_BEHIND', logicalTable: record.logicalTable, partitionKey: record.partitionKey, detail: `${record.templateVersion} < ${group.templateVersion}` })
      }
      if (record.reopenedAt) findings.push({ code: 'REOPENED', logicalTable: record.logicalTable, partitionKey: record.partitionKey, detail: record.reopenedAt })
    }
    for (const name of existingTables) {
      if (isPhysicalPartitionName(name) && !registered.has(name)) findings.push({ code: 'UNREGISTERED_PARTITION', logicalTable: name.replace(/_p_.*$/, ''), detail: name })
    }
    const byTable = new Map<string, typeof records>()

    for (const record of records) byTable.set(record.logicalTable, [...(byTable.get(record.logicalTable) ?? []), record])
    for (const [logical, list] of byTable) {
      const periods = list.filter(record => record.rangeStartUtc && record.rangeEndUtc).sort((a, b) => String(a.rangeStartUtc).localeCompare(String(b.rangeStartUtc)))

      for (let i = 1; i < periods.length; i++) {
        const previousEnd = String(periods[i - 1].rangeEndUtc); const start = String(periods[i].rangeStartUtc)

        if (start < previousEnd) findings.push({ code: 'RANGE_OVERLAP', logicalTable: logical, partitionKey: periods[i].partitionKey, detail: `${start} < ${previousEnd}` })
      }
    }

    return findings
  }
}
