import { randomUUID } from 'node:crypto'
import type { Transaction } from 'sequelize'

import { postEntry } from '@modules/accounting/application/ledger'
import { inventoryWriteOffEntry, refundCostEntry, saleCostEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { averageCost, divHalfUp, ValuationError } from '../domain/valuation'
import { SequelizeSaleCostLineModel } from '../infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { InventoryValuation, type UnitRef } from './inventory-valuation'

type Row = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))

/**
 * Las tablas existen solo tras la migración de valoración: sin ellas el costeo se omite y la venta no falla.
 * Se consulta el catálogo (nunca una consulta que falle: en Postgres abortaría la transacción de la venta).
 */
async function valuationReady (schema: string, transaction: Transaction): Promise<boolean> {
  const probe = sequelizeStockHistoryProbe(connect(), schema, transaction)
  return await tableHasColumns(probe, 'inventory_cost_layers', ['qtyOnHand']) && await tableHasColumns(probe, 'sale_cost_lines', ['saleRef'])
}

/**
 * Costo de ventas (roadmap 07 F11). En la transacción de la venta, después del decremento de stock: retira las
 * unidades de la capa al promedio y congela el costo (`sale_cost_lines`); al final de la venta postea un asiento
 * `SALE_COST` (Dr 6135 / Cr 1435). Devolución y cancelación reintegran al costo congelado de la venta
 * (`REFUND_COST`, Dr 1435 / Cr 6135). Nunca bloquea una venta: sin costo conocido registra null y no postea.
 */
export class SaleCosting {
  private readonly schema: string

  constructor (private readonly storeId: string, private readonly transaction: Transaction) {
    this.schema = getTenantName(storeId)
  }

  private async stockRow (unit: UnitRef): Promise<{ stock: number, managed: boolean } | null> {
    const row = unit.unitType === 'PRODUCT'
      ? await SequelizeProductModel.schema(this.schema).findOne({ attributes: ['stock', 'manageStock'], where: { pId: unit.unitId }, raw: true, transaction: this.transaction }) as unknown as Row | null
      : await SequelizeProductExtra.schema(this.schema).findOne({ attributes: ['stock', 'manageStock'], where: { exPid: unit.unitId }, raw: true, transaction: this.transaction }) as unknown as Row | null
    if (!row) return null
    const managed = row.manageStock === null || row.manageStock === undefined ? true : [true, 1, '1', 'true'].includes(row.manageStock as never)
    return { stock: Number(row.stock ?? 0), managed }
  }

  /** Salida por venta de `qty` unidades ya descontadas del stock. */
  async issue (unit: UnitRef, qty: number, saleRef: string, recipe?: { productId: string, recipeId: string }): Promise<void> {
    if (!Number.isInteger(qty) || qty <= 0 || !await valuationReady(this.schema, this.transaction)) return
    const row = await this.stockRow(unit)
    if (!row || !row.managed) return
    const valuation = new InventoryValuation(this.storeId, this.transaction)
    const layer = await valuation.lock(unit, row.stock + qty)
    let costMinor: bigint | null = null
    if (layer.qtyOnHand >= qty) costMinor = (await valuation.issue(layer, qty)).costMinor
    await SequelizeSaleCostLineModel.schema(this.schema).create({
      id: randomUUID(), idStore: this.storeId, saleRef, saleId: null, kind: 'SALE', docRef: recipe ? `recipe:${recipe.recipeId}` : null, sourceUnitId: recipe?.productId ?? null, unitType: unit.unitType, unitId: unit.unitId, qty,
      costMinor: costMinor === null ? null : String(costMinor), costSource: costMinor === null ? 'UNKNOWN' : layer.costSource, createdAt: new Date()
    }, { transaction: this.transaction })
  }

  /** Cierra la venta: asocia el id y postea el costo total conocido. */
  async post (port: TransactionPort, input: { saleRef: string, saleId: string, actorId: string, accountingDate: string }): Promise<void> {
    if (!await valuationReady(this.schema, this.transaction)) return
    const lines = SequelizeSaleCostLineModel.schema(this.schema)
    await lines.update({ saleId: input.saleId }, { where: { saleRef: input.saleRef, kind: 'SALE' }, transaction: this.transaction })
    const rows = await lines.findAll({ attributes: ['costMinor'], where: { saleRef: input.saleRef, kind: 'SALE' }, raw: true, transaction: this.transaction }) as unknown as Row[]
    const total = rows.reduce((sum, row) => sum + (row.costMinor == null ? 0n : big(row.costMinor)), 0n)
    const draft = saleCostEntry({ saleRef: input.saleRef, saleId: input.saleId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor: total })
    if (draft) await postEntry(port, this.storeId, draft)
  }

  /**
   * Reintegro por devolución o cancelación de `qty` unidades de la venta `saleId` (stock ya aumentado). Entra al
   * costo congelado pendiente, descontando reintegros anteriores y absorbiendo el residuo en el último.
   * Sin snapshot se conserva el promedio vigente; con capa sin valor el reintegro queda sin costo.
   */
  async restore (port: TransactionPort, input: { saleId: string, unit: UnitRef, qty: number, docRef: string, actorId: string, accountingDate: string }): Promise<void> {
    if (!Number.isInteger(input.qty) || input.qty <= 0 || !await valuationReady(this.schema, this.transaction)) return
    const row = await this.stockRow(input.unit)
    if (!row || !row.managed) return
    const lines = SequelizeSaleCostLineModel.schema(this.schema)
    const sold = await lines.findAll({
      attributes: ['saleRef', 'kind', 'qty', 'costMinor'], where: { saleId: input.saleId, unitType: input.unit.unitType, unitId: input.unit.unitId }, raw: true, transaction: this.transaction
    }) as unknown as Row[]
    const sales = sold.filter(line => line.kind === 'SALE')
    const returns = sold.filter(line => line.kind === 'RETURN')
    const soldQty = sales.reduce((sum, line) => sum + Number(line.qty), 0)
    const returnedQty = returns.reduce((sum, line) => sum + Number(line.qty), 0)
    const remainingQty = soldQty - returnedQty
    // El llamador ya bloqueó y aumentó el stock en esta transacción. Fallar aquí revierte todo el reintegro.
    // Sin snapshot (venta anterior a F11), el límite sigue a cargo del módulo de devoluciones.
    if (sales.length > 0 && input.qty > remainingQty) {
      throw new ValuationError('VALUATION_RETURN_EXCEEDS_SALE', 'El reintegro supera las unidades de la venta pendientes de devolver')
    }
    const valuation = new InventoryValuation(this.storeId, this.transaction)
    const layer = await valuation.lock(input.unit, row.stock - input.qty)
    const known = sales.length > 0 && sales.every(line => line.costMinor != null) && soldQty > 0
    let costMinor: bigint | null = null
    if (layer.valueMinor !== null) {
      if (known) {
        const soldCost = sales.reduce((sum, line) => sum + big(line.costMinor), 0n)
        const returnedCost = returns.reduce((sum, line) => sum + big(line.costMinor), 0n)
        // Un reintegro anterior sin valorar no traslada su costo a las unidades devueltas hoy.
        const unvaluedQty = returns.filter(line => line.costMinor == null).reduce((sum, line) => sum + Number(line.qty), 0)
        const unvaluedCost = divHalfUp(soldCost * BigInt(unvaluedQty), BigInt(soldQty))
        const remainingCost = soldCost - returnedCost - unvaluedCost
        if (remainingCost < 0n) {
          throw new ValuationError('VALUATION_RETURN_COST_EXCEEDED', 'El costo ya reintegrado supera el costo congelado de la venta')
        }
        costMinor = input.qty === remainingQty ? remainingCost : divHalfUp(remainingCost * BigInt(input.qty), BigInt(remainingQty))
      } else {
        // Venta sin costo congelado (anterior a la apertura): entra al promedio vigente [VALIDAR CONTADOR].
        const average = averageCost(layer)
        costMinor = average === null ? 0n : average * BigInt(input.qty)
      }
      await valuation.receive(layer, input.qty, costMinor, false)
    } else {
      // Capa sin valor: las unidades vuelven sin costo (la apertura valorada sigue pendiente).
      await valuation.lock(input.unit, row.stock)
    }
    await lines.create({
      id: randomUUID(), idStore: this.storeId, saleRef: String(sales[0]?.saleRef ?? input.saleId), saleId: input.saleId, kind: 'RETURN', docRef: input.docRef,
      unitType: input.unit.unitType, unitId: input.unit.unitId, qty: input.qty, costMinor: costMinor === null ? null : String(costMinor),
      costSource: costMinor === null ? 'UNKNOWN' : 'VALUED', createdAt: new Date()
    }, { transaction: this.transaction })
    const draft = costMinor === null ? null : refundCostEntry({ sourceId: `refund-cost:${input.docRef}:${input.unit.unitId}`.slice(0, 120), saleId: input.saleId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor })
    if (draft) await postEntry(port, this.storeId, draft)
  }

  /** Ajuste a la baja ya aplicado al stock: sale al promedio y postea la pérdida. Devuelve el costo (null = desconocido). */
  async writeOff (port: TransactionPort, input: { unit: UnitRef, qty: number, stockAfter: number, adjustmentId: string, reason: string, actorId: string, accountingDate: string }): Promise<bigint | null> {
    if (!Number.isInteger(input.qty) || input.qty <= 0 || !await valuationReady(this.schema, this.transaction)) return null
    const valuation = new InventoryValuation(this.storeId, this.transaction)
    const layer = await valuation.lock(input.unit, input.stockAfter + input.qty)
    if (layer.qtyOnHand < input.qty) return null
    const { costMinor } = await valuation.issue(layer, input.qty)
    const draft = costMinor === null ? null : inventoryWriteOffEntry({ adjustmentId: input.adjustmentId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor, reason: input.reason })
    if (draft) await postEntry(port, this.storeId, draft)
    return costMinor
  }
}
