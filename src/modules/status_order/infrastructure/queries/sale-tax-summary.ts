import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import DataLoader from 'dataloader'

export interface SaleTaxLineView {
  taxCode: string
  taxKind: string
  rate: number
  base: number
  tax: number
  lineCount: number
}

/** TAX-2.3: persisted per-rate breakdown of a sale (never recomputed from the catalog). */
export async function readSaleTaxSummary (idStore: string, saleId: string): Promise<SaleTaxLineView[]> {
  return (await readSaleTaxSummaries(idStore, [saleId])).get(saleId) ?? []
}

/**
 * TAX-2.7: StoreOrders.taxSummary en listados sin N+1. Un DataLoader por request y tienda agrupa todas
 * las ventas visibles: se localizan en sale_index y se lee una vez por partición (saleNo IN (...)).
 */
const loadersByRequest = new WeakMap<object, Map<string, DataLoader<string, SaleTaxLineView[]>>>()

export async function readSaleTaxSummaries (idStore: string, saleIds: readonly string[]): Promise<Map<string, SaleTaxLineView[]>> {
  const bySale = new Map<string, SaleTaxLineView[]>(saleIds.map(id => [id, []]))

  if (saleIds.length === 0) return bySale
  const sql = sequelizeSqlPort(idStore)
  const located = await sql.query<{ saleId: string, partitionKey: string, saleNo: number }>(
    `SELECT "saleId","partitionKey","saleNo" FROM ${sql.table('sale_index')} WHERE "saleId" IN (:ids)`, { ids: [...new Set(saleIds)] })
  const byPartition = new Map<string, Map<number, string>>()

  for (const row of located) {
    const group = byPartition.get(row.partitionKey) ?? new Map<number, string>()

    group.set(Number(row.saleNo), row.saleId)
    byPartition.set(row.partitionKey, group)
  }
  for (const [key, sales] of byPartition) {
    const table = await partitionRouter.forKey(sql, 'sale_tax', key)
    const rows = await sql.query<Record<string, unknown>>(`SELECT * FROM ${table} WHERE "saleNo" IN (:saleNos) ORDER BY "taxCode","rate","taxKind"`,
      { saleNos: [...sales.keys()] })

    for (const row of rows) {
      bySale.get(sales.get(Number(row.saleNo)) as string)?.push({
        taxCode: String(row.taxCode), taxKind: String(row.taxKind), rate: Number(row.rate),
        base: Number(row.base), tax: Number(row.tax), lineCount: Number(row.lineCount)
      })
    }
  }

  return bySale
}

export function saleTaxSummaryLoader (requestKey: object, idStore: string): DataLoader<string, SaleTaxLineView[]> {
  let byStore = loadersByRequest.get(requestKey)

  if (!byStore) {
    byStore = new Map()
    loadersByRequest.set(requestKey, byStore)
  }
  let loader = byStore.get(idStore)

  if (!loader) {
    loader = new DataLoader<string, SaleTaxLineView[]>(async ids => {
      const bySale = await readSaleTaxSummaries(idStore, ids)

      return ids.map(id => bySale.get(id) ?? [])
    }, { maxBatchSize: 500 })
    byStore.set(idStore, loader)
  }

  return loader
}
