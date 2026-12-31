import { QueryTypes, type Sequelize } from 'sequelize'
import { partitionRegistry, partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'

import type { SaleCostStore } from '../../../inventory_valuation/application/sale-cost-store'
import { createSaleCostStore } from '../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import { SALE_COST_LINE } from '../../../inventory_valuation/infrastructure/persistence/sale-cost-line.partition'
import {
 rollupCategories, rollupProducts, rollupSlots
} from '../../../sales/infrastructure/persistence/sale-rollup'
import { perPartitionSql, salePartitionKeys } from '../../../status_order/infrastructure/persistence/sale-history.views'
import {
 amountCoverage, calculateRows, type DimensionFacts, type ProfitRowCalc, sortRows
} from '../../domain/metrics/profitability'
import type {
 MetricCoverage, ProfitabilityDimension, ProfitabilityPage, ProfitabilityQuery, ProfitabilityRow
} from '../../domain/types'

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
  /** Margen objetivo del comercio (%); null = sin objetivo. Lo usa el veredicto de cada fila. */
  targetMarginPct?: () => Promise<number | null>
}

export interface ProfitabilityComputation {
  rows: ProfitRowCalc[]
  /** Impuesto recaudado en el periodo (si ≠ 0, el ingreso por fila queda null). */
  salesTaxMinor: bigint
  unattributedQty: number
  soldQty: number
  unknownQty: number
  targetMarginPct: number | null
}

/** Devoluciones completadas confirmadas en el periodo por producto o categoría de la línea devuelta. */
async function refundFacts (deps: ProfitabilityDeps, dimension: ProfitabilityDimension, fromMs: number, toMs: number, productId?: string): Promise<Map<string, { units: number, exTax: bigint }>> {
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
      WHERE r."status" = 'COMPLETED' AND rt."state" = :concluded AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt${productId ? ' AND l."productId" = :productId' : ''}`,
  'SELECT NULL AS "key", 0 AS "units", 0 AS "amount", 0 AS "tax" WHERE 1 = 0')
  const rows = await deps.sequelize.query<{ key: string | null, units: number | string, amount: number | string, tax: number | string }>(
    `SELECT "key", SUM("units") AS "units", SUM("amount") AS "amount", SUM("tax") AS "tax" FROM (${union}) u GROUP BY "key"`,
    { type: QueryTypes.SELECT, replacements: { concluded: ORDER_STATE_CONCLUDED, startAt, endAt, ...(productId ? { productId } : {}) } })
  const out = new Map<string, { units: number, exTax: bigint }>()

  for (const row of rows) out.set(String(row.key ?? ''), { units: Number(row.units ?? 0), exTax: big(row.amount) - big(row.tax) })

  return out
}

/** Control de existencias del producto (null = gestionado, mismo criterio que `SaleCosting`). */
export const isStockManaged = (value: unknown): boolean => value === null || value === undefined || [true, 1, '1', 'true'].includes(value as never)

/** Producto dueño de cada complemento; los que ya no están en el catálogo no aparecen. */
async function extraOwners (deps: ProfitabilityDeps, extraIds: string[]): Promise<Map<string, string>> {
  if (!extraIds.length) return new Map()
  const rows = await models.ProductExtra.schema(deps.tenant).findAll({ attributes: ['exPid', 'pId'], where: { exPid: extraIds }, raw: true }) as unknown as Array<{ exPid: string, pId: string | null }>

  return new Map(rows.filter(row => row.pId != null).map(row => [String(row.exPid), String(row.pId)]))
}

/** Platos con alguna receta: desde cuándo la tienen y si sigue activa. */
async function recipeProducts (deps: ProfitabilityDeps, productIds: string[]): Promise<Map<string, { sinceMs: number, active: boolean }>> {
  const out = new Map<string, { sinceMs: number, active: boolean }>()

  if (!productIds.length || !await tableHasColumns(sequelizeStockHistoryProbe(deps.sequelize, deps.tenant), 'product_recipe_lines', ['ingredientId'])) return out
  const rows = await models.ProductRecipe.schema(deps.tenant).findAll({ attributes: ['productId', 'active', 'createdAt'], where: { productId: productIds }, raw: true }) as unknown as Array<{ productId: string, active: unknown, createdAt: string | Date }>

  for (const row of rows) {
    const known = out.get(String(row.productId))

    out.set(String(row.productId), {
      sinceMs: Math.min(known?.sinceMs ?? Infinity, new Date(row.createdAt).getTime()),
      active: Boolean(known?.active) || [true, 1, '1', 'true'].includes(row.active as never)
    })
  }

  return out
}

/** Platos vendidos en ventas que no tienen ninguna línea de costo suya (cuenta platos, no insumos). */
async function dishesWithoutCost (deps: ProfitabilityDeps, scope: { fromMs: number, toMs: number, statusIds: string[] }, dishIds: string[]): Promise<Map<string, number>> {
  if (!dishIds.length || !scope.statusIds.length) return new Map()
  const sql = sequelizeSqlPort(deps.storeId, null, deps.sequelize)
  const keys = await salePartitionKeys(deps.port, scope)
  const costTables = new Map<string, string>()

  for (const key of keys) if (await partitionRegistry.find(sql, SALE_COST_LINE, key)) costTables.set(key, String(await partitionRouter.forKey(sql, SALE_COST_LINE, key)))
  // SQL plano: líneas vendidas y costo viven en la partición de cada venta; no hay modelo para tablas particionadas.
  const union = await perPartitionSql(deps.port, keys, p => `
      SELECT l."productId" AS "key", SUM(l."quantity") AS "units"
      FROM ${p.index} i INNER JOIN ${p.line} l ON l."saleNo" = i."saleNo"
      WHERE i."idStatus" IN (:statusIds) AND i."partitionKey" = '${p.key}' AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs
        AND l."productId" IN (:dishIds)
        ${costTables.has(p.key) ? `AND NOT EXISTS (SELECT 1 FROM ${costTables.get(p.key)} c WHERE c."saleId" = i."saleId" AND c."kind" = 'SALE' AND COALESCE(c."sourceUnitId", c."unitId") = l."productId")` : ''}
      GROUP BY l."productId"`, 'SELECT NULL AS "key", 0 AS "units" WHERE 1 = 0')
  const rows = await deps.sequelize.query<{ key: string, units: number | string }>(
    `SELECT "key", SUM("units") AS "units" FROM (${union}) u GROUP BY "key"`, { type: QueryTypes.SELECT, replacements: { ...scope, dishIds } })

  return new Map(rows.map(row => [String(row.key), Number(row.units)]))
}

/**
 * Unidades vendidas sin línea de costo por producto: ventas anteriores a que toda venta la dejara. Sin receta es la
 * diferencia exacta entre vendidas y costeadas. Un plato con receta se costea en unidades de insumo, que no son
 * comparables: solo se buscan sus ventas sin costo si el periodo empieza antes de su primera receta o ya no la tiene
 * activa (con receta activa toda venta deja costo), para no recorrer las ventas del periodo en cada consulta.
 */
async function uncostedUnits (
  deps: ProfitabilityDeps, scope: { fromMs: number, toMs: number, statusIds: string[] }, sold: readonly DimensionFacts[], costedQty: ReadonlyMap<string, number>
): Promise<Map<string, number>> {
  const missing = new Map<string, number>()
  const recipes = await recipeProducts(deps, sold.map(f => f.key))
  const dishes: string[] = []

  for (const f of sold) {
    const costed = costedQty.get(f.key) ?? 0
    const recipe = recipes.get(f.key)

    if (!recipe || costed === 0) { if (f.saleUnits > costed) missing.set(f.key, f.saleUnits - costed) } else if (!recipe.active || scope.fromMs < recipe.sinceMs) dishes.push(f.key)
  }
  for (const [key, units] of await dishesWithoutCost(deps, scope, dishes)) missing.set(key, units)

  return missing
}

/**
 * Rentabilidad bruta por producto o categoría del periodo. Ingreso: resumen de ventas (rollup) + devoluciones por
 * confirmación; costo: costo congelado neto del puerto (SALE − RETURN, en vivo: ≈ 1,7 s por año a 1 M de ventas, por
 * eso solo esta consulta lo lee, nunca la gráfica). Sin estimaciones: sin ingreso exacto o con costo incompleto → null.
 * `productId` (solo PRODUCT, diagnóstico de un producto): limita ingreso, devoluciones y costo a ese producto; su fila es
 * idéntica a la de la tabla completa salvo `profitSharePct`, que se calcula sobre las filas devueltas (100 % con una sola). El impuesto del periodo (`salesTaxMinor`) sigue siendo el de todo el periodo, igual
 * que en la tabla, porque decide si el ingreso por fila es exacto. El costo de un complemento es de su producto dueño, que
 * ya lleva su ingreso. Las unidades vendidas sin línea de costo cuentan como costo desconocido; por categoría es un mínimo
 * (vendidas − costeadas: los insumos de receta pueden ocultarlo).
 */
export async function computeProfitability (deps: ProfitabilityDeps, range: { startAt: string, endAt: string }, dimension: ProfitabilityDimension, productId?: string): Promise<ProfitabilityComputation> {
  const query = { dimension }
  const fromMs = Date.parse(range.startAt)
  const toMs = Date.parse(range.endAt)
  const statusIds = await deps.concludedStatusIds()
  const store = deps.store ?? createSaleCostStore(deps.storeId, null)
  const [slots, revenue, refunds, costUnits, costCategories, targetMarginPct] = await Promise.all([
    rollupSlots(deps.port, { fromMs, toMs, statusIds }),
    query.dimension === 'PRODUCT' ? rollupProducts(deps.port, { fromMs, toMs, statusIds, productId }) : rollupCategories(deps.port, { fromMs, toMs, statusIds }),
    refundFacts(deps, query.dimension, fromMs, toMs, query.dimension === 'PRODUCT' ? productId : undefined),
    query.dimension === 'PRODUCT' ? store.unitTotals({ fromMs, toMs }) : Promise.resolve([]),
    query.dimension === 'CATEGORY' ? store.categoryTotals({ fromMs, toMs }) : Promise.resolve([]),
    deps.targetMarginPct ? deps.targetMarginPct() : Promise.resolve(null)
  ])
  const salesTax = slots.reduce((sum, slot) => sum + slot.taxMinor, 0n)
  const facts = new Map<string, DimensionFacts>()
  const fact = (key: string): DimensionFacts => {
    const existing = facts.get(key)

    if (existing) return existing
    const created: DimensionFacts = { key, saleNetMinor: 0n, saleUnits: 0, refundUnits: 0, refundExTaxMinor: 0n, saleCostMinor: 0n, saleUnknownQty: 0, returnCostMinor: 0n, returnUnknownQty: 0, extraSaleCostMinor: 0n, extraSaleUnknownQty: 0 }

    facts.set(key, created)

    return created
  }

  for (const row of revenue) {
    const f = fact('productId' in row ? row.productId : row.categoryId)

    f.saleNetMinor += row.netMinor
    f.saleUnits += row.units
  }
  for (const [key, value] of refunds) { const f = fact(key)

 f.refundUnits += value.units; f.refundExTaxMinor += value.exTax }
  let unattributedQty = 0
  let soldQty = 0
  let unknownQty = 0
  const addCost = (key: string, kind: 'SALE' | 'RETURN', costMinor: bigint, unknown: number): void => {
    const f = fact(key)

    if (kind === 'SALE') { f.saleCostMinor += costMinor; f.saleUnknownQty += unknown } else { f.returnCostMinor += costMinor; f.returnUnknownQty += unknown }
  }
  const costedQty = new Map<string, number>()
  const addMissing = (f: DimensionFacts, units: number): void => { f.saleUnknownQty += units; soldQty += units; unknownQty += units }
  const owners = await extraOwners(deps, [...new Set(costUnits.filter(row => row.unitType !== 'PRODUCT').map(row => row.unitId))])

  for (const row of costUnits) {
    const isExtra = row.unitType !== 'PRODUCT'
    const owner = isExtra ? owners.get(row.unitId) : row.unitId

    // Complemento sin dueño en el catálogo: su costo no se puede atribuir y se avisa.
    if (owner === undefined) {
      if (row.kind === 'SALE') { unattributedQty += row.qty; if (!productId) { soldQty += row.qty; unknownQty += row.unknownQty } }
      continue
    }
    // El puerto de costo no filtra por producto: en el diagnóstico se filtra en memoria.
    if (productId && owner !== productId) continue
    addCost(owner, row.kind, row.costMinor, row.unknownQty)
    if (row.kind !== 'SALE') continue
    soldQty += row.qty
    unknownQty += row.unknownQty
    if (isExtra) {
      const f = fact(owner)

      f.extraSaleCostMinor += row.costMinor
      f.extraSaleUnknownQty += row.unknownQty
    } else costedQty.set(owner, (costedQty.get(owner) ?? 0) + row.qty)
  }
  for (const row of costCategories) {
    if (row.kind === 'SALE') { soldQty += row.qty; unknownQty += row.unknownQty; costedQty.set(row.categoryId, (costedQty.get(row.categoryId) ?? 0) + row.qty - row.extraQty) }
    addCost(row.categoryId, row.kind, row.costMinor, row.unknownQty)
  }
  const sold = [...facts.values()].filter(f => f.saleUnits > 0)

  if (dimension === 'PRODUCT') for (const [key, units] of await uncostedUnits(deps, { fromMs, toMs, statusIds }, sold, costedQty)) addMissing(fact(key), units)
  else for (const f of sold) if (f.saleUnits > (costedQty.get(f.key) ?? 0)) addMissing(f, f.saleUnits - (costedQty.get(f.key) ?? 0))
  // Un producto solo con costo, sin venta ni devolución en el periodo, no es una fila de rentabilidad. Por categoría se
  // conserva: las líneas de costo antiguas se guardaron sin categoría y ocultarlas las sacaría de la tabla.
  const moved = [...facts.values()].filter(f => dimension === 'CATEGORY' || f.saleUnits !== 0 || f.refundUnits !== 0 || f.saleNetMinor !== 0n || f.refundExTaxMinor !== 0n)
  const rows = calculateRows(moved, salesTax, targetMarginPct)

  return { rows, salesTaxMinor: salesTax, unattributedQty, soldQty, unknownQty, targetMarginPct }
}

/**
 * Página de rentabilidad (tabla del tablero) desde `computeProfitability`; el diagnóstico de un producto usa la
 * misma computación, así ambos muestran exactamente los mismos números y veredicto.
 */
export async function readProfitability (deps: ProfitabilityDeps, range: { startAt: string, endAt: string }, query: ProfitabilityQuery): Promise<ProfitabilityPage> {
  const { rows: all, salesTaxMinor: salesTax, unattributedQty, soldQty, unknownQty } = await computeProfitability(deps, range, query.dimension)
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
    belowCost: row.belowCost,
    verdict: row.verdict
  }))
  const notes: string[] = []

  if (salesTax !== 0n) notes.push('El periodo tiene impuestos recaudados: el resumen de ventas por producto/categoría no guarda el impuesto de cada línea, así que el ingreso sin impuestos por fila no es exacto y no se estima (ingreso, utilidad, margen y markup quedan vacíos). El costo sí se informa.')
  if (all.some(row => row.cost === null)) notes.push('Hay productos o categorías con unidades vendidas sin costo conocido: su costo neto, utilidad, margen y markup no se calculan (no se completan con ceros).')
  if (unattributedQty > 0) notes.push(`Hay costo de complementos (extras) por ${Math.round(unattributedQty)} unidades cuyo producto ya no está en el catálogo y no se atribuye a ninguno: la utilidad por producto puede estar sobrestimada en esa parte.`)
  notes.push('Utilidad bruta de los productos = ingreso sin impuestos − costo de ventas neto (ventas menos devoluciones del periodo, cada una en su fecha de reconocimiento). No incluye domicilios ni descuenta gastos operativos.')
  const coverage: MetricCoverage = {
    unitsPct: soldQty <= 0 ? null : Math.round(((soldQty - unknownQty) / soldQty) * 10000) / 100,
    amountPct: amountCoverage(all),
    soldUnits: Math.round(soldQty),
    unknownCostUnits: Math.round(unknownQty)
  }

  return { rows, total: all.length, coverage, notes }
}
