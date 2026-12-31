import { randomUUID } from 'node:crypto'

import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'
import { col, fn, literal, Op, type Transaction } from 'sequelize'

import type { UnitRef } from '../../application/inventory-valuation'
import type {
  CostCategoryTotals, CostKind, CostRange, CostSlotTotals, CostUnitTotals, OpenUnknownUnits, ReturnCost, SaleCostRow, SaleCostStore, SoldCostLine, StagedSaleCost
} from '../../application/sale-cost-store'
import { costRow, SLOT_MS } from '../../application/sale-cost-store'
import { SequelizeSaleCostLineModel } from '../db/sequelize/models/sequelize-cost-layer.model'

type Row = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const text = (value: bigint | null): string | null => value === null ? null : String(value)

/**
 * Single-table adapter over `sale_cost_lines` (PostgreSQL and any engine without partitions).
 * It has no sale category nor recognition instant: a row counts in the period of its `createdAt`
 * (the sale's own instant for a sale, the confirmation for a return) and `categoryId` reads as ''.
 */
export class SingleTableSaleCostStore implements SaleCostStore {
  private readonly schema: string

  constructor (private readonly storeId: string, private readonly transaction: Transaction | null) {
    this.schema = getTenantName(storeId)
  }

  private get lines () { return SequelizeSaleCostLineModel.schema(this.schema) }

  async ready (): Promise<boolean> {
    return await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema, this.transaction ?? undefined), 'sale_cost_lines', ['saleRef'])
  }

  async stage (line: StagedSaleCost): Promise<void> {
    await this.lines.create({
      id: randomUUID(), idStore: this.storeId, saleRef: line.saleRef, saleId: null, kind: 'SALE', docRef: line.docRef, sourceUnitId: line.sourceUnitId,
      unitType: line.unit.unitType, unitId: line.unit.unitId, qty: line.qty, costMinor: text(line.costMinor), costSource: line.costSource, createdAt: new Date(line.createdAtMs)
    }, { transaction: this.transaction ?? undefined })
  }

  async settle (input: { saleRef: string, saleId: string }): Promise<Array<{ costMinor: bigint | null }>> {
    // The line counts in the period of its sale: `stage` ran before the header existed and may fall in the previous slot.
    const at = await this.saleInstant(input.saleId)

    await this.lines.update({ saleId: input.saleId, ...(at === null ? {} : { createdAt: new Date(at) }) }, { where: { saleRef: input.saleRef, kind: 'SALE' }, transaction: this.transaction ?? undefined })
    const rows = await this.lines.findAll({ attributes: ['costMinor'], where: { saleRef: input.saleRef, kind: 'SALE' }, raw: true, transaction: this.transaction ?? undefined }) as unknown as Row[]

    return rows.map(row => ({ costMinor: row.costMinor == null ? null : big(row.costMinor) }))
  }

  /** Instant of the sale in the light history (null before that migration: the line keeps its own). */
  private async saleInstant (saleId: string): Promise<number | null> {
    if (!this.transaction || !await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema, this.transaction), 'sale_index', ['saleId', 'createdAtMs'])) return null
    const port = sequelizeSqlPort(this.storeId, this.transaction, connect())
    // SQL plano: `sale_index` pertenece al historial particionado y no tiene modelo Sequelize.
    const [row] = await port.query<{ createdAtMs: number | string }>(`SELECT "createdAtMs" FROM ${port.table('sale_index')} WHERE "saleId" = :saleId`, { saleId })

    return row ? Number(row.createdAtMs) : null
  }

  async linesOf (saleId: string, unit: UnitRef): Promise<SoldCostLine[]> {
    const rows = await this.lines.findAll({
      attributes: ['saleRef', 'kind', 'qty', 'costMinor', 'costSource'], where: { saleId, unitType: unit.unitType, unitId: unit.unitId }, raw: true, transaction: this.transaction
    }) as unknown as Row[]

    return rows.map(row => ({ saleRef: String(row.saleRef), kind: row.kind as CostKind, qty: Number(row.qty), costMinor: row.costMinor == null ? null : big(row.costMinor), costSource: String(row.costSource), categoryId: null }))
  }

  async rowsOf (saleId: string): Promise<SaleCostRow[]> {
    const rows = await this.lines.findAll({ attributes: ['unitType', 'unitId', 'sourceUnitId', 'kind', 'qty', 'costMinor'], where: { saleId }, raw: true, transaction: this.transaction }) as unknown as Row[]

    return rows.map(costRow)
  }

  async append (line: ReturnCost): Promise<void> {
    await this.lines.create({
      id: randomUUID(), idStore: this.storeId, saleRef: line.saleRef, saleId: line.saleId, kind: 'RETURN', docRef: line.docRef, unitType: line.unit.unitType, unitId: line.unit.unitId,
      qty: line.qty, costMinor: text(line.costMinor), costSource: line.costSource, createdAt: new Date(line.recognizedAtMs)
    }, { transaction: this.transaction ?? undefined })
  }

  private async rows (range: CostRange, extra: string[], group: string[]): Promise<Row[]> {
    return await this.lines.findAll({
      attributes: [...extra, 'kind', [fn('SUM', col('qty')), 'qty'], [fn('SUM', col('costMinor')), 'cost'], [fn('SUM', literal('CASE WHEN "costMinor" IS NULL THEN "qty" ELSE 0 END')), 'unknownQty']],
      where: { idStore: this.storeId, createdAt: { [Op.gte]: new Date(range.fromMs), [Op.lt]: new Date(range.toMs) } },
      group: [...group, 'kind'], raw: true, transaction: this.transaction
    }) as unknown as Row[]
  }

  async slotTotals (range: CostRange): Promise<CostSlotTotals[]> {
    // No grouped slot expression is portable between SQLite and PostgreSQL: rows of the range are folded here.
    const rows = await this.lines.findAll({
      attributes: ['createdAt', 'kind', 'qty', 'costMinor'],
      where: { idStore: this.storeId, createdAt: { [Op.gte]: new Date(range.fromMs), [Op.lt]: new Date(range.toMs) } }, raw: true, transaction: this.transaction
    }) as unknown as Array<{ createdAt: Date | string, kind: CostKind, qty: number, costMinor: unknown }>
    const out = new Map<string, CostSlotTotals>()

    for (const row of rows) {
      const slot = Math.floor(new Date(row.createdAt).getTime() / SLOT_MS)
      const key = `${slot}|${row.kind}`
      const acc = out.get(key) ?? { slot, kind: row.kind, qty: 0, costMinor: 0n, unknownQty: 0 }

      acc.qty += Number(row.qty)
      if (row.costMinor == null) acc.unknownQty += Number(row.qty); else acc.costMinor += big(row.costMinor)
      out.set(key, acc)
    }

    return [...out.values()].sort((a, b) => a.slot - b.slot || a.kind.localeCompare(b.kind))
  }

  async unitTotals (range: CostRange): Promise<CostUnitTotals[]> {
    const out = new Map<string, CostUnitTotals>()

    for (const row of await this.rows(range, ['unitType', 'unitId', 'sourceUnitId'], ['unitType', 'unitId', 'sourceUnitId'])) {
      // Recipe ingredients are charged to the sold dish.
      const unitType = row.sourceUnitId ? 'PRODUCT' : String(row.unitType)
      const unitId = String(row.sourceUnitId ?? row.unitId)
      const kind = row.kind as CostKind
      const key = `${unitType}|${unitId}|${kind}`
      const acc = out.get(key) ?? { unitType, unitId, kind, qty: 0, costMinor: 0n, unknownQty: 0 }

      acc.qty += Number(row.qty ?? 0); acc.costMinor += big(row.cost); acc.unknownQty += Number(row.unknownQty ?? 0)
      out.set(key, acc)
    }

    return [...out.values()]
  }

  async openUnknownUnits (range: CostRange): Promise<OpenUnknownUnits[]> {
    const rows = await this.lines.findAll({
      attributes: ['saleId', 'saleRef', 'unitType', 'unitId', 'sourceUnitId', [literal('SUM(CASE WHEN "kind" = \'RETURN\' THEN -"qty" ELSE "qty" END)'), 'net']],
      where: { idStore: this.storeId, costMinor: null, createdAt: { [Op.gte]: new Date(range.fromMs), [Op.lt]: new Date(range.toMs) } },
      group: ['saleId', 'saleRef', 'unitType', 'unitId', 'sourceUnitId'], raw: true, transaction: this.transaction
    }) as unknown as Row[]
    const bySale = new Map<string, OpenUnknownUnits>()

    for (const row of rows) {
      const unitType = row.sourceUnitId ? 'PRODUCT' : String(row.unitType)
      const unitId = String(row.sourceUnitId ?? row.unitId)
      const key = `${String(row.saleId ?? row.saleRef)}|${unitType}|${unitId}`
      const acc = bySale.get(key) ?? { unitType, unitId, qty: 0 }

      acc.qty += Number(row.net ?? 0)
      bySale.set(key, acc)
    }

    const out = new Map<string, OpenUnknownUnits>()

    for (const { unitType, unitId, qty } of bySale.values()) {
      if (qty === 0) continue
      const acc = out.get(`${unitType}|${unitId}`) ?? { unitType, unitId, qty: 0 }

      acc.qty += Math.abs(qty)
      out.set(`${unitType}|${unitId}`, acc)
    }

    return [...out.values()]
  }

  async categoryTotals (range: CostRange): Promise<CostCategoryTotals[]> {
    const out = new Map<CostKind, CostCategoryTotals>()

    for (const row of await this.unitTotals(range)) {
      const acc = out.get(row.kind) ?? { categoryId: '', kind: row.kind, qty: 0, costMinor: 0n, unknownQty: 0, extraQty: 0 }

      acc.qty += row.qty; acc.costMinor += row.costMinor; acc.unknownQty += row.unknownQty
      if (row.unitType === 'EXTRA') acc.extraQty += row.qty
      out.set(row.kind, acc)
    }

    return [...out.values()]
  }
}
