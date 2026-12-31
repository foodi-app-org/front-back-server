import type { Transaction } from 'sequelize'
import { partitionRegistry, partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { SALE_HISTORY_GROUP } from '@modules/status_order/infrastructure/persistence/sale-history.partitions'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { type PhysicalTable, sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogWarning } from '@shared/utils/logger.utils'

import type { UnitRef } from '../../application/inventory-valuation'
import type {
  CostCategoryTotals, CostKind, CostRange, CostSlotTotals, CostUnitTotals, OpenUnknownUnits, ReturnCost, SaleCostRow, SaleCostStore, SoldCostLine, StagedSaleCost
} from '../../application/sale-cost-store'
import { costRow } from '../../application/sale-cost-store'
import { SALE_COST_LINE } from './sale-cost-line.partition'
import { costTableFor, insertCostLines } from './sale-cost-line.writer'
import {
 liveOpenUnknown, rollupCostByCategory, rollupCostByUnit, rollupCostSlots
} from './sale-cost-rollup'

const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
/**
 * `issue` runs before the sale exists: its id, its partition and its instant are unknown (the draft
 * is created by the first sold line, the header later). The lines are therefore STAGED in memory,
 * keyed by the transaction object and the sale reference, and written by `settle` once
 * `sale_index` knows the sale, straight into the partition of THAT sale. The transaction is the
 * lifetime: a rollback drops it with the stage, so no row can outlive a failed sale, and a stage
 * never written (a sale that does not reach `post`) leaves nothing behind. The ledger side effects
 * of `issue` (layer decrement) stay in the transaction as before.
 */
const staged = new WeakMap<Transaction, Map<string, StagedSaleCost[]>>()

export class PartitionedSaleCostStore implements SaleCostStore {
  private readonly sql: SqlPort

  constructor (storeId: string, private readonly transaction: Transaction | null, private readonly now: () => Date = () => new Date()) {
    this.sql = sequelizeSqlPort(storeId, transaction, connect())
  }

  async ready (): Promise<boolean> {
    try {
      const rows = await this.sql.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name: this.sql.table('partition_registry').replace(/^"|"$/g, '') })

      return Number(rows[0]?.n ?? 0) > 0
    } catch {
      return false
    }
  }

  async stage (line: StagedSaleCost): Promise<void> {
    if (!this.transaction) throw new Error('El costo de una venta se registra dentro de la transacción de la venta')
    const bySale = staged.get(this.transaction) ?? new Map<string, StagedSaleCost[]>()

    bySale.set(line.saleRef, [...bySale.get(line.saleRef) ?? [], line])
    staged.set(this.transaction, bySale)
  }

  /** The sale's partition key and instant, from `sale_index` (raw SQL: the table is the router's catalog of sales). */
  private async saleOf (saleId: string): Promise<{ partitionKey: string, createdAtMs: number } | null> {
    const [row] = await this.sql.query<{ partitionKey: string, createdAtMs: number | string }>(
      `SELECT "partitionKey", "createdAtMs" FROM ${this.sql.table('sale_index')} WHERE "saleId" = :saleId`, { saleId })

    return row ? { partitionKey: String(row.partitionKey), createdAtMs: Number(row.createdAtMs) } : null
  }

  async settle (input: { saleRef: string, saleId: string }): Promise<Array<{ costMinor: bigint | null }>> {
    const bySale = this.transaction ? staged.get(this.transaction) : undefined
    const lines = bySale?.get(input.saleRef) ?? []

    bySale?.delete(input.saleRef)
    if (!lines.length) return []
    const sale = await this.saleOf(input.saleId)
    let key: string
    let recognizedAtMs: number

    if (sale) {
      key = sale.partitionKey
      recognizedAtMs = sale.createdAtMs
    } else {
      // Never lose a frozen cost: a sale not (yet) indexed is costed where its first line was costed.
      LogWarning(`[sale-cost] venta ${input.saleId} sin fila en sale_index: costo guardado en la partición del instante de registro`)
      recognizedAtMs = Math.min(...lines.map(line => line.createdAtMs))
      key = await partitionRouter.keyFor(this.sql, SALE_HISTORY_GROUP, new Date(recognizedAtMs))
    }
    await insertCostLines(this.sql, await costTableFor(this.sql, key, this.now()), lines.map(line => ({
      saleId: input.saleId, saleRef: line.saleRef, kind: 'SALE' as const, docRef: line.docRef, unitType: line.unit.unitType, unitId: line.unit.unitId, sourceUnitId: line.sourceUnitId, categoryId: line.categoryId,
      qty: line.qty, costMinor: line.costMinor, costSource: line.costSource, createdAtMs: line.createdAtMs, recognizedAtMs
    })))

    return lines.map(line => ({ costMinor: line.costMinor }))
  }

  /** Tables that can hold the rows of a sale: its partition, or every partition when the sale is not indexed (legacy). */
  private async tablesOfSale (saleId: string): Promise<PhysicalTable[]> {
    const sale = await this.saleOf(saleId)

    if (sale) {
      const record = await partitionRegistry.find(this.sql, SALE_COST_LINE, sale.partitionKey)

      return record ? [await partitionRouter.forKey(this.sql, SALE_COST_LINE, sale.partitionKey)] : []
    }

    return await partitionRouter.forRange(this.sql, SALE_COST_LINE, null, null)
  }

  async linesOf (saleId: string, unit: UnitRef): Promise<SoldCostLine[]> {
    const out: SoldCostLine[] = []

    for (const table of await this.tablesOfSale(saleId)) {
      const rows = await this.sql.query<Record<string, unknown>>(
        `SELECT "saleRef", "kind", "qty", CAST("costMinor" AS TEXT) AS "costMinor", "costSource", "categoryId" FROM ${table}
          WHERE "saleId" = :saleId AND "unitType" = :unitType AND "unitId" = :unitId ORDER BY "costNo"`, { saleId, unitType: unit.unitType, unitId: unit.unitId })

      for (const row of rows) {
        out.push({ saleRef: String(row.saleRef), kind: row.kind as CostKind, qty: Number(row.qty), costMinor: row.costMinor == null ? null : big(row.costMinor), costSource: String(row.costSource), categoryId: row.categoryId == null ? null : String(row.categoryId) })
      }
    }

    return out
  }

  async rowsOf (saleId: string): Promise<SaleCostRow[]> {
    const out: SaleCostRow[] = []

    for (const table of await this.tablesOfSale(saleId)) {
      const rows = await this.sql.query<Record<string, unknown>>(`SELECT "unitType", "unitId", "sourceUnitId", "kind", "qty", CAST("costMinor" AS TEXT) AS "costMinor" FROM ${table} WHERE "saleId" = :saleId ORDER BY "costNo"`, { saleId })

      out.push(...rows.map(costRow))
    }

    return out
  }

  async append (line: ReturnCost): Promise<void> {
    // The return is stored with the ORIGINAL sale; the period it counts in is its confirmation.
    const sale = await this.saleOf(line.saleId)
    const key = sale?.partitionKey ?? await partitionRouter.keyFor(this.sql, SALE_HISTORY_GROUP, new Date(line.recognizedAtMs))

    await insertCostLines(this.sql, await costTableFor(this.sql, key, this.now()), [{
      saleId: line.saleId, saleRef: line.saleRef, kind: 'RETURN', docRef: line.docRef, unitType: line.unit.unitType, unitId: line.unit.unitId, sourceUnitId: null, categoryId: line.categoryId,
      qty: line.qty, costMinor: line.costMinor, costSource: line.costSource, createdAtMs: this.now().getTime(), recognizedAtMs: line.recognizedAtMs
    }])
  }

  async slotTotals (range: CostRange): Promise<CostSlotTotals[]> { return await rollupCostSlots(this.sql, range) }

  async unitTotals (range: CostRange): Promise<CostUnitTotals[]> { return await rollupCostByUnit(this.sql, range) }

  async openUnknownUnits (range: CostRange): Promise<OpenUnknownUnits[]> { return await liveOpenUnknown(this.sql, range) }

  async categoryTotals (range: CostRange): Promise<CostCategoryTotals[]> { return await rollupCostByCategory(this.sql, range) }
}
