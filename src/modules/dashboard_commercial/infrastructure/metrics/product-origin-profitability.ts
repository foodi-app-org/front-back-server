import { allocateMinor } from '@modules/sales/domain/allocate-minor'
import { lotGroupOf, type LotOrigin } from '@modules/stock/domain/inventory-lots'
import { InventoryLotReader } from '@modules/stock/infrastructure/lots/inventory-lot.reader'
import { lotsReady } from '@modules/stock/infrastructure/lots/inventory-lots'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { QueryTypes } from 'sequelize'

import { SALE_COST_LINE } from '../../../inventory_valuation/infrastructure/persistence/sale-cost-line.partition'
import { partitionRegistry, partitionRouter } from '../../../partitioning/main/partition-catalog'
import { perPartitionSql, salePartitionKeys } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { grossOutcome } from '../../domain/metrics/profitability-engine'
import type { ProductOriginProfitability, ProductOriginProfitabilityRow } from '../../domain/types'
import type { ProfitabilityDeps } from './profitability-reader'

type Row = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const money = (minor: bigint | null): number | null => minor === null ? null : Number(minor) / 100
const CHUNK = 500

interface SoldSale { ref: string, baseMinor: bigint, averageCostMinor: bigint | null, usedAsIngredient: boolean, keptQty: number }

/**
 * Ventas concluidas del periodo con este producto: ingreso sin impuestos de sus líneas (neto de descuentos y de todo lo
 * devuelto hasta hoy, sin sus complementos) y el costo contable que quedó congelado en cada una.
 */
async function soldSales (deps: ProfitabilityDeps, productId: string, fromMs: number, toMs: number): Promise<SoldSale[]> {
  const statusIds = await deps.concludedStatusIds()

  if (statusIds.length === 0) return []
  const keys = await salePartitionKeys(deps.port, { fromMs, toMs })
  const sql = sequelizeSqlPort(deps.storeId, null, deps.sequelize)
  const costTables = new Map<string, string>()

  for (const key of keys) if (await partitionRegistry.find(sql, SALE_COST_LINE, key)) costTables.set(key, String(await partitionRouter.forKey(sql, SALE_COST_LINE, key)))
  const cents = (value: string): string => `CAST(ROUND(100 * ${value}) AS INTEGER)`
  // SQL plano: líneas, complementos, devoluciones y costo viven en la partición de cada venta; no hay modelo para tablas particionadas.
  const union = await perPartitionSql(deps.port, keys, p => `
    SELECT i."saleId" AS "saleId", i."pCodeRef" AS "ref", l."lineId" AS "lineId",
      CASE WHEN COALESCE(l."free", false) THEN 0 ELSE ${cents('COALESCE(l."unitPrice", 0) * COALESCE(l."quantity", 1)')} END AS "own",
      CASE WHEN COALESCE(l."free", false) THEN 0 ELSE (SELECT COALESCE(SUM(${cents('COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1)')}), 0) FROM ${p.extra} e WHERE e."lineNo" = l."lineNo") END AS "extras",
      CASE WHEN l."taxBase" IS NULL THEN NULL ELSE ${cents('l."taxBase"')} END AS "base",
      ${cents('COALESCE(o."netTotal" - COALESCE(o."taxAddedTotal", 0), 0)')} AS "saleNet", CASE WHEN o."netTotal" IS NULL THEN 0 ELSE 1 END AS "hasNet",
      (SELECT COALESCE(SUM(CASE WHEN COALESCE(c."free", false) THEN 0 ELSE ${cents('COALESCE(c."unitPrice", 0) * COALESCE(c."quantity", 1)')} END), 0) FROM ${p.line} c WHERE c."saleNo" = l."saleNo")
        + (SELECT COALESCE(SUM(CASE WHEN COALESCE(f."free", false) THEN 0 ELSE ${cents('COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1)')} END), 0) FROM ${p.line} f JOIN ${p.extra} e ON e."lineNo" = f."lineNo" WHERE f."saleNo" = l."saleNo") AS "saleGross",
      (SELECT COALESCE(SUM(ri."amountMinor" - COALESCE(ri."taxAmountMinor", 0)), 0) FROM ${deps.table('sale_refund_items')} ri JOIN ${deps.table('sale_refunds')} r ON r."id" = ri."refundId" AND r."status" = 'COMPLETED' WHERE ri."shoppingCartId" = l."lineId") AS "refunded",
      ${costTables.has(p.key) ? `(SELECT SUM(CASE WHEN k."kind" = 'SALE' THEN k."costMinor" ELSE -k."costMinor" END) FROM ${costTables.get(p.key)} k WHERE k."saleId" = i."saleId" AND k."unitType" = 'PRODUCT' AND k."unitId" = :productId AND k."sourceUnitId" IS NULL)` : 'NULL'} AS "cost",
      ${costTables.has(p.key) ? `(SELECT COUNT(*) FROM ${costTables.get(p.key)} k WHERE k."saleId" = i."saleId" AND k."unitType" = 'PRODUCT' AND k."unitId" = :productId AND k."sourceUnitId" IS NULL AND k."costMinor" IS NULL)` : '1'} AS "unknownCost",
      ${costTables.has(p.key) ? `(SELECT COUNT(*) FROM ${costTables.get(p.key)} k WHERE k."saleId" = i."saleId" AND k."unitType" = 'PRODUCT' AND k."unitId" = :productId AND k."sourceUnitId" IS NOT NULL)` : '0'} AS "ingredientUses",
      COALESCE(l."quantity", 1) - (SELECT COALESCE(SUM(ri."quantity"), 0) FROM ${deps.table('sale_refund_items')} ri JOIN ${deps.table('sale_refunds')} r ON r."id" = ri."refundId" AND r."status" = 'COMPLETED' WHERE ri."shoppingCartId" = l."lineId") AS "keptQty"
    FROM ${p.index} i JOIN ${p.sale} o ON o."saleNo" = i."saleNo" JOIN ${p.line} l ON l."saleNo" = i."saleNo" AND l."productId" = :productId
    WHERE i."partitionKey" = '${p.key}' AND i."idStatus" IN (:statusIds) AND i."createdAtMs" >= :fromMs AND i."createdAtMs" < :toMs`,
  'SELECT NULL AS "saleId", NULL AS "ref", NULL AS "lineId", 0 AS "own", 0 AS "extras", NULL AS "base", 0 AS "saleNet", 0 AS "hasNet", 0 AS "saleGross", 0 AS "refunded", NULL AS "cost", 1 AS "unknownCost", 0 AS "ingredientUses", 0 AS "keptQty" WHERE 1 = 0')
  const rows = await deps.sequelize.query<Row>(union, { type: QueryTypes.SELECT, replacements: { productId, statusIds, fromMs, toMs } })
  const sales = new Map<string, SoldSale>()

  for (const row of rows) {
    const [own, extras, gross] = [big(row.own), big(row.extras), big(row.saleGross)]
    const lineGross = own + extras
    // Con impuestos la base de la línea ya viene neta de descuentos; sin ellos es su parte del neto de la venta.
    const lineNet = row.base != null ? big(row.base) : Number(row.hasNet) === 1 && gross > 0n ? (big(row.saleNet) * lineGross + gross / 2n) / gross : lineGross
    const kept = lineNet - big(row.refunded)
    const ownNet = lineGross > 0n ? (kept * own + lineGross / 2n) / lineGross : 0n
    const ref = String(row.ref)
    const known = sales.get(ref)

    if (known) { known.baseMinor += ownNet; known.keptQty += Number(row.keptQty) }
    else sales.set(ref, { ref, baseMinor: ownNet, averageCostMinor: Number(row.unknownCost) > 0 || row.cost == null ? null : big(row.cost), usedAsIngredient: Number(row.ingredientUses) > 0, keptQty: Number(row.keptQty) })
  }

  return [...sales.values()]
}

/**
 * Rentabilidad ANALÍTICA de un producto por procedencia: cuánto dejó lo preparado y cuánto lo comprado a cada proveedor,
 * con el costo con el que entró cada lote. No reemplaza la utilidad contable, que usa el costo promedio; ambas se devuelven
 * por separado y para las mismas ventas. Misma fórmula de utilidad que el resto del sistema (`grossOutcome`); sin costo
 * conocido no hay cifra.
 *
 * Ingreso y costo NO coinciden siempre con `getProductProfitability`: aquí son las ventas del periodo netas de todo lo
 * devuelto hasta hoy y sin complementos; allá cada devolución resta en el periodo en que se confirmó y los complementos
 * del producto cuentan.
 */
export async function readProductOriginProfitability (deps: ProfitabilityDeps, productId: string, range: { startAt: string, endAt: string }): Promise<ProductOriginProfitability> {
  const empty: ProductOriginProfitability = { ready: false, rows: [], untracedSales: 0, untracedRevenue: 0, revenueExTax: 0, accountingCost: null, accountingProfit: null, analyticCost: null, analyticProfit: null }

  if (!await lotsReady(deps.storeId)) return empty
  const sales = await soldSales(deps, productId, Date.parse(range.startAt), Date.parse(range.endAt))
  const reader = new InventoryLotReader(deps.storeId, true)
  const uses = new Map<string, Array<{ lotId: string, qty: number }>>()

  for (let index = 0; index < sales.length; index += CHUNK) {
    for (const [ref, lots] of await reader.soldLots(productId, sales.slice(index, index + CHUNK).map(sale => sale.ref))) uses.set(ref, lots)
  }
  const lots = await reader.lotCosts([...new Set([...uses.values()].flatMap(items => items.map(item => item.lotId)))])
  const acc = new Map<string, { row: Omit<ProductOriginProfitabilityRow, 'revenueExTax' | 'cost' | 'profit' | 'marginPct'>, revenue: bigint, cost: bigint }>()
  let [revenue, accounting, untracedRevenue] = [0n, 0n, 0n]
  let accountingKnown = true
  let untracedSales = 0

  for (const sale of sales) {
    revenue += sale.baseMinor
    if (sale.averageCostMinor === null) accountingKnown = false
    else accounting += sale.averageCostMinor
    // Si la misma venta también lo gastó como insumo de un plato, no se sabe qué lote fue de la venta directa.
    const taken = sale.usedAsIngredient ? [] : (uses.get(sale.ref) ?? []).filter(item => item.qty > 0)
    // Vendida antes de llevar lotes o mezclada con receta: su ingreso y su costo no se atribuyen a ningún origen. Una cortesía
    // no tiene ingreso, pero sí costo (o uno desconocido); devuelta por completo no deja nada que atribuir.
    const nothingLeft = sale.baseMinor === 0n && (sale.averageCostMinor === null ? sale.keptQty <= 0 : sale.averageCostMinor === 0n)

    if (taken.length === 0) { if (!nothingLeft) { untracedRevenue += sale.baseMinor; untracedSales++ } continue }
    const weights = taken.map(item => BigInt(item.qty))
    const shares = sale.baseMinor >= 0n ? allocateMinor(sale.baseMinor, weights) : allocateMinor(-sale.baseMinor, weights).map(value => -value)

    taken.forEach((item, index) => {
      const lot = lots.get(item.lotId)
      const origin = (lot?.origin ?? 'LEGACY') as LotOrigin
      const key = `${origin}|${lot?.supplierId ?? ''}`
      const entry = acc.get(key) ?? { row: { key, origin, group: lotGroupOf(origin), supplierId: lot?.supplierId ?? null, supplierName: lot?.supplierName ?? null, units: 0, unknownCostUnits: 0, provisional: false }, revenue: 0n, cost: 0n }

      entry.row.units += item.qty
      entry.revenue += shares[index]
      if (lot?.unitCostMinor == null) entry.row.unknownCostUnits += item.qty
      else entry.cost += lot.unitCostMinor * BigInt(item.qty)
      entry.row.provisional ||= lot?.provisional === true
      acc.set(key, entry)
    })
  }
  const rows = [...acc.values()].sort((a, b) => b.row.units - a.row.units || a.row.key.localeCompare(b.row.key)).map(({ row, revenue: income, cost }) => {
    const known = row.unknownCostUnits === 0 ? cost : null
    const outcome = grossOutcome(income, known)

    return { ...row, revenueExTax: money(income), cost: money(known), profit: money(outcome.profit), marginPct: outcome.marginPct }
  })
  const analytic = untracedSales === 0 && rows.every(row => row.unknownCostUnits === 0) ? [...acc.values()].reduce((sum, entry) => sum + entry.cost, 0n) : null
  const official = accountingKnown ? accounting : null

  return {
    ready: true, rows, untracedSales, untracedRevenue: Number(untracedRevenue) / 100, revenueExTax: Number(revenue) / 100,
    accountingCost: money(official), accountingProfit: money(grossOutcome(revenue, official).profit),
    analyticCost: money(analytic), analyticProfit: money(grossOutcome(revenue, analytic).profit)
  }
}
