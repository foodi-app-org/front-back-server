import type { Transaction } from 'sequelize'
import { postEntry } from '@modules/accounting/application/ledger'
import { inventoryWriteOffEntry, refundCostEntry, refundCostSourceId, saleCostEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 averageCost, divHalfUp, ValuationError
} from '../domain/valuation'
import { createSaleCostStore } from '../infrastructure/persistence/create-sale-cost-store'
import { InventoryValuation, type UnitRef } from './inventory-valuation'
import type { SaleCostStore } from './sale-cost-store'
import { KEPT_BY_ORIGINAL } from './sale-cost-store'

type Row = Record<string, unknown>

/**
 * Las tablas existen solo tras la migración de valoración: sin ellas el costeo se omite y la venta no falla.
 * Se consulta el catálogo (nunca una consulta que falle: en Postgres abortaría la transacción de la venta).
 */
async function valuationReady (schema: string, transaction: Transaction, store: SaleCostStore): Promise<boolean> {
  return await tableHasColumns(sequelizeStockHistoryProbe(connect(), schema, transaction), 'inventory_cost_layers', ['qtyOnHand']) && await store.ready()
}

/**
 * Costo de ventas (roadmap 07 F11). En la transacción de la venta, después del decremento de stock: retira las
 * unidades de la capa al promedio y congela el costo (`sale_cost_lines`); al final de la venta postea un asiento
 * `SALE_COST` (Dr 6135 / Cr 1435). Devolución y cancelación reintegran al costo congelado de la venta
 * (`REFUND_COST`, Dr 1435 / Cr 6135). Nunca bloquea una venta: sin costo conocido registra null y no postea.
 */
export class SaleCosting {
  private readonly schema: string

  private readonly store: SaleCostStore

  private readonly now: () => Date

  /** `store` and `now` are injectable (contract tests, a return confirmed at another instant); by default the adapter of the engine and the wall clock. */
  constructor (private readonly storeId: string, private readonly transaction: Transaction, options: { store?: SaleCostStore, now?: () => Date } = {}) {
    this.schema = getTenantName(storeId)
    this.now = options.now ?? (() => new Date())
    this.store = options.store ?? createSaleCostStore(storeId, transaction, this.now)
  }

  /** Category the catalog gives a product (null when none): the same one the sale line freezes, so revenue and cost share it. */
  private async categoryOf (productId: string): Promise<string | null> {
    const row = await SequelizeProductModel.schema(this.schema).findOne({ attributes: ['carProId'], where: { pId: productId }, raw: true, transaction: this.transaction }) as unknown as Row | null

    return row?.carProId == null ? null : String(row.carProId)
  }

  private async stockRow (unit: UnitRef): Promise<{ stock: number, managed: boolean, categoryId: string | null } | null> {
    const row = unit.unitType === 'PRODUCT'
      ? await SequelizeProductModel.schema(this.schema).findOne({ attributes: ['stock', 'manageStock', 'carProId'], where: { pId: unit.unitId }, raw: true, transaction: this.transaction }) as unknown as Row | null
      : await SequelizeProductExtra.schema(this.schema).findOne({ attributes: ['stock', 'manageStock', 'pId'], where: { exPid: unit.unitId }, raw: true, transaction: this.transaction }) as unknown as Row | null

    if (!row) return null
    const managed = row.manageStock === null || row.manageStock === undefined ? true : [true, 1, '1', 'true'].includes(row.manageStock as never)
    // El complemento se vende dentro de la línea de su producto: su costo va a la categoría del dueño.
    const categoryId = unit.unitType === 'EXTRA' ? (row.pId == null ? null : await this.categoryOf(String(row.pId))) : row.carProId == null ? null : String(row.carProId)

    return { stock: Number(row.stock ?? 0), managed, categoryId }
  }

  /**
   * Salida por venta de `qty` unidades ya descontadas del stock. Toda unidad vendida deja su línea: sin control de
   * inventario no hay capa que mover y el costo queda desconocido (null), nunca ausente ni en cero.
   * `frozen`: unidades que acaban de volver por la corrección de su venta; salen al mismo costo con el que se vendieron.
   */
  async issue (unit: UnitRef, qty: number, saleRef: string, recipe?: { productId: string, recipeId: string }, frozen?: { qty: number, costMinor: bigint, keptByOriginal?: boolean }): Promise<void> {
    if (!Number.isInteger(qty) || qty <= 0 || !await valuationReady(this.schema, this.transaction, this.store)) return
    const row = await this.stockRow(unit)

    if (!row) return
    let costMinor: bigint | null = null
    let costSource = 'UNKNOWN'

    // Apagaron su control después de vender: no volvió al inventario y su costo sigue en la venta original.
    if (!row.managed && frozen?.keptByOriginal && frozen.qty >= qty) { costMinor = 0n; costSource = KEPT_BY_ORIGINAL }
    if (frozen?.keptByOriginal) frozen = undefined
    if (row.managed) {
      const valuation = new InventoryValuation(this.storeId, this.transaction)
      const layer = await valuation.lock(unit, row.stock + qty)

      if (frozen && frozen.qty > 0 && frozen.qty <= qty && layer.qtyOnHand >= qty && layer.valueMinor !== null && frozen.costMinor <= layer.valueMinor && frozen.qty < layer.qtyOnHand) {
        const rest = await valuation.remove(layer, frozen.qty, frozen.costMinor)
        const added = qty > frozen.qty ? (await valuation.issue(rest, qty - frozen.qty)).costMinor : 0n

        costMinor = added === null ? null : frozen.costMinor + added
      } else if (layer.qtyOnHand >= qty) costMinor = (await valuation.issue(layer, qty)).costMinor
      if (costMinor !== null) costSource = layer.costSource
    }
    // The sale has no id yet (nor a partition): the line waits in the store until `post` (see PartitionedSaleCostStore).
    await this.store.stage({
      saleRef, docRef: recipe ? `recipe:${recipe.recipeId}` : null, unit, sourceUnitId: recipe?.productId ?? null,
      categoryId: recipe ? await this.categoryOf(recipe.productId) : row.categoryId, qty, costMinor,
      costSource, createdAtMs: this.now().getTime()
    })
  }

  /** Cierra la venta: asocia el id y postea el costo total conocido. */
  async post (port: TransactionPort, input: { saleRef: string, saleId: string, actorId: string, accountingDate: string }): Promise<void> {
    if (!await valuationReady(this.schema, this.transaction, this.store)) return
    const rows = await this.store.settle({ saleRef: input.saleRef, saleId: input.saleId })
    const total = rows.reduce((sum, row) => sum + (row.costMinor ?? 0n), 0n)
    const draft = saleCostEntry({ saleRef: input.saleRef, saleId: input.saleId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor: total })

    if (draft) await postEntry(port, this.storeId, draft)
  }

  /**
   * Reintegro por devolución o cancelación de `qty` unidades de la venta `saleId` (stock ya aumentado). Entra al
   * costo congelado pendiente, descontando reintegros anteriores y absorbiendo el residuo en el último.
   * Sin costo congelado entra al promedio vigente; si tampoco hay promedio, el reintegro queda sin costo.
   */
  async restore (port: TransactionPort, input: { saleId: string, unit: UnitRef, qty: number, docRef: string, actorId: string, accountingDate: string }): Promise<void> {
    if (!Number.isInteger(input.qty) || input.qty <= 0 || !await valuationReady(this.schema, this.transaction, this.store)) return
    const row = await this.stockRow(input.unit)

    if (!row || !row.managed) return
    const sold = await this.store.linesOf(input.saleId, input.unit)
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
    // Un 0 cuyo costo se quedó en la venta original no es lo que costó: vuelve al promedio, como lo que se vendió sin costo.
    const known = sales.length > 0 && sales.every(line => line.costMinor !== null && line.costSource !== KEPT_BY_ORIGINAL) && soldQty > 0
    let costMinor: bigint | null = null
    const average = averageCost(layer)

    // Sin costo congelado y con la capa vacía no hay costo que devolver: nunca se inventa uno en cero.
    if (layer.valueMinor !== null && (known || average !== null)) {
      if (known) {
        const soldCost = sales.reduce((sum, line) => sum + (line.costMinor ?? 0n), 0n)
        const returnedCost = returns.reduce((sum, line) => sum + (line.costMinor ?? 0n), 0n)
        // Un reintegro anterior sin valorar no traslada su costo a las unidades devueltas hoy.
        const unvaluedQty = returns.filter(line => line.costMinor === null).reduce((sum, line) => sum + Number(line.qty), 0)
        const unvaluedCost = divHalfUp(soldCost * BigInt(unvaluedQty), BigInt(soldQty))
        const remainingCost = soldCost - returnedCost - unvaluedCost

        if (remainingCost < 0n) {
          throw new ValuationError('VALUATION_RETURN_COST_EXCEEDED', 'El costo ya reintegrado supera el costo congelado de la venta')
        }
        costMinor = input.qty === remainingQty ? remainingCost : divHalfUp(remainingCost * BigInt(input.qty), BigInt(remainingQty))
      } else {
        // Venta sin costo congelado (anterior a la apertura): entra al promedio vigente [VALIDAR CONTADOR].
        costMinor = average! * BigInt(input.qty)
      }
      await valuation.receive(layer, input.qty, costMinor, false)
    } else {
      // Capa sin valor: las unidades vuelven sin costo (la apertura valorada sigue pendiente).
      await valuation.lock(input.unit, row.stock)
    }
    await this.store.append({
      saleId: input.saleId, saleRef: sales[0]?.saleRef ?? input.saleId, docRef: input.docRef, unit: input.unit, categoryId: sales[0]?.categoryId ?? null, qty: input.qty, costMinor,
      costSource: costMinor === null ? 'UNKNOWN' : 'VALUED', recognizedAtMs: this.now().getTime()
    })
    const draft = costMinor === null ? null : refundCostEntry({ sourceId: refundCostSourceId(input.docRef, input.unit.unitId), saleId: input.saleId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor })

    if (draft) await postEntry(port, this.storeId, draft)
  }

  /** Ajuste a la baja ya aplicado al stock: sale al promedio y postea la pérdida. Devuelve el costo (null = desconocido). */
  async writeOff (port: TransactionPort, input: { unit: UnitRef, qty: number, stockAfter: number, adjustmentId: string, reason: string, actorId: string, accountingDate: string }): Promise<bigint | null> {
    if (!Number.isInteger(input.qty) || input.qty <= 0 || !await valuationReady(this.schema, this.transaction, this.store)) return null
    const valuation = new InventoryValuation(this.storeId, this.transaction)
    const layer = await valuation.lock(input.unit, input.stockAfter + input.qty)

    if (layer.qtyOnHand < input.qty) return null
    const { costMinor } = await valuation.issue(layer, input.qty)
    const draft = costMinor === null ? null : inventoryWriteOffEntry({ adjustmentId: input.adjustmentId, accountingDate: input.accountingDate, createdBy: input.actorId, costMinor, reason: input.reason })

    if (draft) await postEntry(port, this.storeId, draft)

    return costMinor
  }
}
