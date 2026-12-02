import DataLoader from 'dataloader'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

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
  const rows = await models.SaleTaxLine.schema(getTenantName(idStore)).findAll({
    where: { saleId, idStore }, order: [['taxCode', 'ASC'], ['rate', 'ASC'], ['taxKind', 'ASC']], raw: true
  }) as unknown as Array<Record<string, unknown>>
  return rows.map(row => ({
    taxCode: String(row.taxCode), taxKind: String(row.taxKind), rate: Number(row.rate),
    base: Number(row.base), tax: Number(row.tax), lineCount: Number(row.lineCount)
  }))
}

/**
 * TAX-2.7: StoreOrders.taxSummary en listados sin N+1. Un DataLoader por request y tienda
 * agrupa todas las ventas visibles en una sola consulta (saleId IN (...)), usando el índice (saleId).
 */
const loadersByRequest = new WeakMap<object, Map<string, DataLoader<string, SaleTaxLineView[]>>>()

export async function readSaleTaxSummaries (idStore: string, saleIds: readonly string[]): Promise<Map<string, SaleTaxLineView[]>> {
  const bySale = new Map<string, SaleTaxLineView[]>(saleIds.map(id => [id, []]))
  if (saleIds.length === 0) return bySale
  const rows = await models.SaleTaxLine.schema(getTenantName(idStore)).findAll({
    where: { saleId: [...new Set(saleIds)], idStore }, order: [['taxCode', 'ASC'], ['rate', 'ASC'], ['taxKind', 'ASC']], raw: true
  }) as unknown as Array<Record<string, unknown>>
  for (const row of rows) {
    bySale.get(String(row.saleId))?.push({
      taxCode: String(row.taxCode), taxKind: String(row.taxKind), rate: Number(row.rate),
      base: Number(row.base), tax: Number(row.tax), lineCount: Number(row.lineCount)
    })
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
