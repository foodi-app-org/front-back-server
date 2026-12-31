import { isPartitionKey } from '@shared/domain/partitioning/partition-key'

import {
 type PartitionCatalog, type PartitionGroup, partitionIndexName, type PartitionTableNames
} from './partition-catalog'
import {
 isPhysicalPartitionName, keyUnderPolicy, type PartitionRecord, PartitionRegistry, PartitionRegistryError, physicalPartitionName, rangeUnderPolicy
} from './partition-registry'
import type { SqlPort } from './sql-port'

/**
 * Turns "this logical table, for this instant / this key / this range" into physical tables.
 *
 * Repositories receive `PhysicalTable` values and interpolate them into their SQL; nothing above
 * the repositories (use cases, resolvers, the domain) ever sees a physical name or a partition key.
 * A `PhysicalTable` can only be produced here, from the registry, after its name is validated.
 */
const minted = new WeakSet<object>()

export class PhysicalTable {
  /** @internal Only the router creates instances. */
  constructor (readonly logical: string, readonly partitionKey: string, readonly name: string, private readonly quoted: string) {
    if (!isPhysicalPartitionName(name) || !isPartitionKey(partitionKey)) throw new PartitionRegistryError(`Nombre físico inválido: ${name}`, 'INVALID_PHYSICAL_NAME')
  }

  /** Quoted name, ready to interpolate into SQL. */
  toString (): string {
    if (!minted.has(this)) throw new PartitionRegistryError('Tabla física no emitida por el enrutador', 'UNTRUSTED_PHYSICAL_TABLE')

    return this.quoted
  }
}

const mint = (sql: SqlPort, record: Pick<PartitionRecord, 'logicalTable' | 'partitionKey' | 'physicalName'>): PhysicalTable => {
  const table = new PhysicalTable(record.logicalTable, record.partitionKey, record.physicalName, sql.table(record.physicalName))

  minted.add(table)

  return table
}

export type GroupTables = Readonly<Record<string, PhysicalTable>> & { readonly partitionKey: string }

export class PartitionRouter {
  constructor (private readonly catalog: PartitionCatalog, private readonly registry: PartitionRegistry = new PartitionRegistry()) {}

  /** The key a record of this instant belongs to. Stored with the record; never recomputed on read. */
  async keyFor (sql: SqlPort, group: string, instant: Date): Promise<string> {
    return keyUnderPolicy(await this.registry.policy(sql, this.catalog.group(group).name), instant)
  }

  /**
   * Tables of a group for a record of this instant, creating the partition if this is the first
   * record of its period. Creation and registration run on the caller's port: inside the caller's
   * transaction they commit or roll back together with the record itself.
   */
  async forWrite (sql: SqlPort, groupName: string, instant: Date, now: Date = new Date()): Promise<GroupTables> {
    const group = this.catalog.group(groupName)
    const policy = await this.registry.policy(sql, group.name)
    const key = keyUnderPolicy(policy, instant)
    const existing = new Map((await this.registry.ofGroup(sql, group.name, key)).map(record => [record.logicalTable, record]))
    const states = new Set([...existing.values()].map(record => record.state))

    if (states.has('ARCHIVED')) throw new PartitionRegistryError(`La partición ${key} de ${group.name} está archivada: no admite escrituras`, 'PARTITION_ARCHIVED')
    // Never block a sale because its period was sealed (a late record or a clock set back): the
    // partition reopens, loses its seal and the health check reports it.
    if (states.has('SEALED')) await this.registry.reopen(sql, group.name, key, now)
    if (existing.size < group.tables.length) {
      const range = rangeUnderPolicy(policy, key)
      const names = (logical: string): PartitionTableNames => this.names(sql, group, logical, key)

      for (const table of group.tables) {
        if (existing.has(table.name)) continue
        for (const statement of table.create(names(table.name))) await sql.exec(statement)
        const record = {
          logicalTable: table.name, partitionKey: key, partitionGroup: group.name, physicalName: physicalPartitionName(table.name, key),
          templateVersion: group.templateVersion, rangeStartUtc: range.start, rangeEndUtc: range.end, createdAt: now.toISOString()
        }

        await this.registry.record(sql, record)
        existing.set(table.name, { ...record, state: 'OPEN', location: null, sealedAt: null, rowCount: null, contentHash: null, reopenedAt: null })
      }
    }

    return Object.freeze({ ...Object.fromEntries(group.tables.map(table => [table.name, mint(sql, existing.get(table.name) as PartitionRecord)])), partitionKey: key }) as GroupTables
  }

  /** Names a template uses for one table of one partition (also used to upgrade old partitions). */
  names (sql: SqlPort, group: PartitionGroup, logical: string, key: string): PartitionTableNames {
    const quotedOf = (name: string): string => sql.table(physicalPartitionName(name, key))
    const self = quotedOf(logical)

    return {
      self,
      sibling: name => {
        if (this.catalog.groupOf(name) !== group) throw new PartitionRegistryError(`${name} no pertenece al grupo ${group.name}`, 'FOREIGN_SIBLING')

        return quotedOf(name)
      },
      index: suffix => partitionIndexName(self, suffix),
      serialKey: sql.dialect === 'postgres' ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY' : 'INTEGER PRIMARY KEY',
      key: /^[A-Za-z0-9_]+$/.test(key) ? key : (() => { throw new PartitionRegistryError(`Clave de partición inválida: ${key}`, 'INVALID_KEY') })(),
      dialect: sql.dialect === 'postgres' ? 'postgres' : 'sqlite',
      global: name => sql.table(name)
    }
  }

  /** The partition a stored key points to. Fails if it does not exist: a stored key is never guessed. */
  async forKey (sql: SqlPort, logical: string, key: string): Promise<PhysicalTable> {
    this.catalog.groupOf(logical)
    const record = await this.registry.find(sql, logical, key)

    if (!record) throw new PartitionRegistryError(`No existe la partición ${key} de ${logical}`, 'PARTITION_NOT_FOUND')

    return mint(sql, record)
  }

  /** Existing partitions that can hold records of [from, to), newest first. Never creates anything. */
  async forRange (sql: SqlPort, logical: string, from: Date | null, to: Date | null): Promise<PhysicalTable[]> {
    this.catalog.groupOf(logical)

    return (await this.registry.intersecting(sql, logical, from, to)).map(record => mint(sql, record))
  }
}
