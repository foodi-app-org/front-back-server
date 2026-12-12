import { QueryTypes, type Sequelize } from 'sequelize'

import type { SaleCostStore } from '../../../inventory_valuation/application/sale-cost-store'
import { createSaleCostStore } from '../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import { rollupCategories, rollupProducts, rollupSlots } from '../../../sales/infrastructure/persistence/sale-rollup'
import { perPartitionSql, salePartitionKeys } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { amountCoverage, calculateRows, sortRows, type DimensionFacts } from '../../domain/metrics/profitability'
import type { MetricCoverage, ProfitabilityDimension, ProfitabilityPage, ProfitabilityQuery, ProfitabilityRow } from '../../domain/types'

type Port = { query: (sql: string, params?: Record<string, unknown>) => Promise<never[]>, table: (name: string) => string }

const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const ORDER_STATE_CONCLUDED = 4
const NO_CATEGORY = 'Sin categoría'
const money = (minor: bigint | null): number | null => minor === null ? null : Number(minor) / 100

export interface ProfitabilityDeps {
  storeId: string
  tenant: string
  sequelize: Sequelize
  port: Port
  concludedStatusIds: () => Promise<string[]>
  table: (name: string) => string
  /** Nombres de la página de resultados (consulta por ids, columnas explícitas). */
  namesOf: (dimension: ProfitabilityDimension, ids: string[]) => Promise<Map<string, string>>
  store?: SaleCostStore
}

/** Devoluciones completadas confirmadas en el periodo por producto o categoría de la línea devuelta. */
async function refundFacts (deps: ProfitabilityDeps, dimension: ProfitabilityDimension, fromMs: number, toMs: number): Promise<Map<string, { units: number, exTax: bigint }>> {
  const column = dimension === 'PRODUCT' ? 'l."productId"' : 'COALESCE(l."categoryId", \'\')'
  const startAt = new Date(fromMs).toISOString()
  const endAt = new Date(toMs).toISOString()
  const keys = await salePartitionKeys(deps.port, { refundsFrom: startAt, refundsTo: endAt })
  // SQL plano: las líneas viven en la partición de cada venta y se agrega por producto/categoría entre particiones.
  const union = await perPartitionSql(deps.port, keys, p => `
      SELECT ${column} AS "key", COALESCE(i."quantity", 0) AS "units", COALESCE(i."amountMinor", 0) AS "amount", COALESCE(i."taxAmountMinor", 0) AS "tax"
      FROM ${deps.table('sale_refunds')} r
      INNER JOIN ${deps.table('sale_refund_items')} i ON i."refundId" = r."id"
      INNER JOIN ${p.index} ro ON ro."saleId" = r."saleId" AND ro."partitionKey" = '${p.key}'
      INNER JOIN ${deps.table('order_status_types')} rt ON rt."idStatus" = ro."idStatus"
      INNER JOIN ${p.line} l ON l."lineId" = i."shoppingCartId"
      WHERE r."status" = 'COMPLETED' AND rt."state" = :concluded AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt`,
  'SELECT NULL AS "key", 0 AS "units", 0 AS "amount", 0 AS "tax" WHERE 1 = 0')
  const rows = await deps.sequelize.query<{ key: string | null, units: number | string, amount: number | string, tax: number | string }>(
    `SELECT "key", SUM("units") AS "units", SUM("amount") AS "amount", SUM("tax") AS "tax" FROM (${union}) u GROUP BY "key"`,
    { type: QueryTypes.SELECT, replacements: { concluded: ORDER_STATE_CONCLUDED, startAt, endAt } })
  const out = new Map<string, { units: number, exTax: bigint }>()
  for (const row of rows) out.set(String(row.key ?? ''), { units: Number(row.units ?? 0), exTax: big(row.amount) - big(row.tax) })

  return out
}

/**
 * Rentabilidad bruta por producto o categoría del periodo. Ingreso: resumen de ventas (rollup) + devoluciones por
 * confirmación; costo: costo congelado neto del puerto (SALE − RETURN, en vivo: ≈ 1,7 s por año a 1 M de ventas, por
 * eso solo esta consulta lo lee, nunca la gráfica). Sin estimaciones: sin ingreso exacto o con costo incompleto → null.
 */
export async function readProfitability (deps: ProfitabilityDeps, range: { startAt: string, endAt: string }, query: ProfitabilityQuery): Promise<ProfitabilityPage> {
  const fromMs = Date.parse(range.startAt)
  const toMs = Date.parse(range.endAt)
  const statusIds = await deps.concludedStatusIds()
  const store = deps.store ?? createSaleCostStore(deps.storeId, null)
  const [slots, revenue, refunds, costUnits, costCategories] = await Promise.all([
    rollupSlots(deps.port, { fromMs, toMs, statusIds }),
    query.dimension === 'PRODUCT' ? rollupProducts(deps.port, { fromMs, toMs, statusIds }) : rollupCategories(deps.port, { fromMs, toMs, statusIds }),
    refundFacts(deps, query.dimension, fromMs, toMs),
    query.dimension === 'PRODUCT' ? store.unitTotals({ fromMs, toMs }) : Promise.resolve([]),
    query.dimension === 'CATEGORY' ? store.categoryTotals({ fromMs, toMs }) : Promise.resolve([])
  ])
  const salesTax = slots.reduce((sum, slot) => sum + slot.taxMinor, 0n)
  const facts = new Map<string, DimensionFacts>()
  const fact = (key: string): DimensionFacts => {
    const existing = facts.get(key)
    if (existing) return existing
    const created: DimensionFacts = { key, saleNetMinor: 0n, saleUnits: 0, refundUnits: 0, refundExTaxMinor: 0n, saleCostMinor: 0n, saleUnknownQty: 0, returnCostMinor: 0n, returnUnknownQty: 0 }
    facts.set(key, created)

    return created
  }
  for (const row of revenue) {
    const f = fact('productId' in row ? row.productId : row.categoryId)
    f.saleNetMinor += row.netMinor
    f.saleUnits += row.units
  }
  for (const [key, value] of refunds) { const f = fact(key); f.refundUnits += value.units; f.refundExTaxMinor += value.exTax }
  let unattributedQty = 0
  let soldQty = 0
  let unknownQty = 0
  const addCost = (key: string, kind: 'SALE' | 'RETURN', costMinor: bigint, unknown: number): void => {
    const f = fact(key)
    if (kind === 'SALE') { f.saleCostMinor += costMinor; f.saleUnknownQty += unknown } else { f.returnCostMinor += costMinor; f.returnUnknownQty += unknown }
  }
  for (const row of costUnits) {
    if (row.kind === 'SALE') { soldQty += row.qty; unknownQty += row.unknownQty }
    // El costo de un complemento (extra) se registra con su propia unidad: no pertenece a ningún producto.
    if (row.unitType !== 'PRODUCT') { if (row.kind === 'SALE') unattributedQty += row.qty; continue }
    addCost(row.unitId, row.kind, row.costMinor, row.unknownQty)
  }
  for (const row of costCategories) {
    if (row.kind === 'SALE') { soldQty += row.qty; unknownQty += row.unknownQty }
    addCost(row.categoryId, row.kind, row.costMinor, row.unknownQty)
  }
  // Una fila de costo sin ingreso ni devolución en el periodo (p. ej. insumo atribuido a un platillo no vendido) no es una fila de rentabilidad.
  const all = calculateRows([...facts.values()], salesTax)
  const ordered = sortRows(all, query.order)
  const page = ordered.slice(query.offset, query.offset + query.limit)
  const names = await deps.namesOf(query.dimension, page.map(row => row.key).filter(key => key !== ''))
  const rows = page.map((row): ProfitabilityRow => ({
    dimension: query.dimension,
    id: row.key === '' ? null : row.key,
    name: row.key === '' ? (query.dimension === 'CATEGORY' ? NO_CATEGORY : null) : names.get(row.key) ?? null,
    units: row.units,
    revenueExTax: money(row.revenueExTax),
    cost: money(row.cost),
    profit: money(row.profit),
    marginPct: row.marginPct,
    markupPct: row.markupPct,
    profitSharePct: row.profitSharePct,
    unknownCostUnits: row.unknownCostUnits,
    belowCost: row.belowCost
  }))
  const notes: string[] = []
  if (salesTax !== 0n) notes.push('El periodo tiene impuestos recaudados: el resumen de ventas por producto/categoría no guarda el impuesto de cada línea, así que el ingreso sin impuestos por fila no es exacto y no se estima (ingreso, utilidad, margen y markup quedan vacíos). El costo sí se informa.')
  if (all.some(row => row.cost === null)) notes.push('Hay productos o categorías con unidades vendidas sin costo conocido: su costo neto, utilidad, margen y markup no se calculan (no se completan con ceros).')
  if (unattributedQty > 0) notes.push(`Hay costo de complementos (extras) por ${Math.round(unattributedQty)} unidades que no se atribuye a ningún producto: la utilidad por producto puede estar sobrestimada en esa parte.`)
  notes.push('Utilidad bruta = ingreso sin impuestos − costo de ventas neto (ventas menos devoluciones del periodo, cada una en su fecha de reconocimiento). No descuenta gastos operativos.')
  const coverage: MetricCoverage = {
    unitsPct: soldQty <= 0 ? null : Math.round(((soldQty - unknownQty) / soldQty) * 10000) / 100,
    amountPct: amountCoverage(all),
    soldUnits: Math.round(soldQty),
    unknownCostUnits: Math.round(unknownQty)
  }

  return { rows, total: all.length, coverage, notes }
}
