import { partitionRegistry, partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { SALE_HISTORY_GROUP } from '@modules/status_order/infrastructure/persistence/sale-history.partitions'
import { partitionRange } from '@shared/domain/partitioning/partition-key'
import type { PhysicalTable, SqlPort } from '@shared/infrastructure/persistence/partitioning'

import type { CostKind } from '../../application/sale-cost-store'
import { SALE_COST_LINE } from './sale-cost-line.partition'

/** A `sale_cost_line` row to write. Money in minor units; `costMinor` null = unknown. */
export interface CostLineRow {
  saleId: string | null
  saleRef: string
  kind: CostKind
  docRef: string | null
  unitType: string
  unitId: string
  sourceUnitId: string | null
  categoryId: string | null
  qty: number
  costMinor: bigint | null
  costSource: string
  createdAtMs: number
  recognizedAtMs: number
}

/** Instant that makes the router pick `key`'s partition (creating the table where it lacks it, reopening a sealed one). */
const instantOf = (key: string): Date => key === 'ALL' ? new Date(0) : partitionRange(key).start as Date

/** Writable partition of `key`: the existing one when open, otherwise through the router (create / reopen). */
export async function costTableFor (sql: SqlPort, key: string, now: Date = new Date()): Promise<PhysicalTable> {
  const record = await partitionRegistry.find(sql, SALE_COST_LINE, key)

  if (record && record.state === 'OPEN') return await partitionRouter.forKey(sql, SALE_COST_LINE, key)
  const tables = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, instantOf(key), now)

  return tables[SALE_COST_LINE]
}

export async function insertCostLines (sql: SqlPort, table: PhysicalTable, rows: readonly CostLineRow[]): Promise<void> {
  for (let start = 0; start < rows.length; start += 100) {
    const params: Record<string, unknown> = {}
    const values = rows.slice(start, start + 100).map((row, index) => {
      const p = (name: string, value: unknown): string => { params[`${name}${index}`] = value

 return `:${name}${index}` }
      const cost = row.costMinor === null ? 'NULL' : `CAST(${p('cost', String(row.costMinor))} AS INTEGER)`

      return `(${p('sale', row.saleId)},${p('ref', row.saleRef)},${p('kind', row.kind)},${p('doc', row.docRef)},${p('ut', row.unitType)},${p('uid', row.unitId)},` +
        `${p('src', row.sourceUnitId)},${p('cat', row.categoryId)},${p('qty', row.qty)},${cost},${p('cs', row.costSource)},${p('at', row.createdAtMs)},${p('rec', row.recognizedAtMs)})`
    })

    await sql.exec(`INSERT INTO ${table} ("saleId","saleRef","kind","docRef","unitType","unitId","sourceUnitId","categoryId","qty","costMinor","costSource","createdAtMs","recognizedAtMs")
      VALUES ${values.join(',')}`, params)
  }
}
