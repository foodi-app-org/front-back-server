import type { UnitRef } from './inventory-valuation'

/**
 * Where the frozen cost of sales and returns is kept. Two adapters answer identically (same contract
 * suite): the partitioned one (SQLite; each row lives in the partition of its ORIGINAL sale) and the
 * single-table one (`sale_cost_lines`, engines without partitions). Costs are `bigint` minor units;
 * `null` cost = unknown, never 0.
 */
export type CostKind = 'SALE' | 'RETURN'

/** Instants are UTC epoch milliseconds; ranges are [fromMs, toMs). */
export interface CostRange { fromMs: number, toMs: number }

/** A sale line costed before the sale has an id (the sale reference is all that is known). */
export interface StagedSaleCost {
  saleRef: string
  docRef: string | null
  unit: UnitRef
  /** Dish a recipe ingredient is charged to. */
  sourceUnitId: string | null
  /** Category the sold line had; null when unknown. */
  categoryId: string | null
  qty: number
  costMinor: bigint | null
  costSource: string
  createdAtMs: number
}

export interface ReturnCost {
  saleId: string
  saleRef: string
  docRef: string
  unit: UnitRef
  categoryId: string | null
  qty: number
  costMinor: bigint | null
  costSource: string
  /** Instant the return is confirmed: the period where its cost is recognized. */
  recognizedAtMs: number
}

/** A stored row of one sale and unit, as `restore` needs it. */
export interface SoldCostLine {
  saleRef: string
  kind: CostKind
  qty: number
  costMinor: bigint | null
  costSource: string
  categoryId: string | null
}

/** Origen de una unidad cuyo costo se quedó en la venta que se corrigió: su 0 no es lo que costó. */
export const KEPT_BY_ORIGINAL = 'CORRECTION'

/** Fila de costo de una venta, con su unidad y el plato que la consumió. */
export interface SaleCostRow { unitType: string, unitId: string, sourceUnitId: string | null, kind: CostKind, qty: number, costMinor: bigint | null }

export interface CostTotals { qty: number, costMinor: bigint, unknownQty: number }
export interface CostSlotTotals extends CostTotals { slot: number, kind: CostKind }
/** Unit the cost is charged to: the sold dish for a recipe ingredient, the unit itself otherwise. */
export interface CostUnitTotals extends CostTotals { unitType: string, unitId: string, kind: CostKind }
/** `categoryId` '' = no category. `extraQty`: part of `qty` that are extras, sold inside their product's line (not comparable with units sold). */
export interface CostCategoryTotals extends CostTotals { categoryId: string, kind: CostKind, extraQty: number }

/** Unidades sin costo de una unidad del catálogo que no se compensan dentro de su propia venta. */
export interface OpenUnknownUnits { unitType: string, unitId: string, qty: number }

export interface SaleCostStore {
  /** Whether the cost can be written now (tables present). Never throws. */
  ready: () => Promise<boolean>
  /** Keeps a SALE line of the transaction's sale until `settle`. Nothing is visible outside the transaction. */
  stage: (line: StagedSaleCost) => Promise<void>
  /** Gives the staged lines of `saleRef` their sale id and place; returns their costs. */
  settle: (input: { saleRef: string, saleId: string }) => Promise<Array<{ costMinor: bigint | null }>>
  /** SALE and RETURN rows of a sale for one unit. */
  linesOf: (saleId: string, unit: UnitRef) => Promise<SoldCostLine[]>
  /** Todas las filas de una venta, en una sola lectura. */
  rowsOf: (saleId: string) => Promise<SaleCostRow[]>
  append: (line: ReturnCost) => Promise<void>
  /** Totals per 15-minute slot (`slot` = floor(recognizedAtMs / 900000)) and kind. */
  slotTotals: (range: CostRange) => Promise<CostSlotTotals[]>
  unitTotals: (range: CostRange) => Promise<CostUnitTotals[]>
  /**
   * Unidades sin costo reconocidas en el rango, comparando venta por venta: una venta sin costo y su PROPIA devolución
   * sin costo se anulan; dos ventas distintas del mismo producto no (pudieron costar diferente).
   */
  openUnknownUnits: (range: CostRange) => Promise<OpenUnknownUnits[]>
  categoryTotals: (range: CostRange) => Promise<CostCategoryTotals[]>
}

export const SLOT_MS = 15 * 60 * 1000

export const costRow = (row: Record<string, unknown>): SaleCostRow => ({
  unitType: String(row.unitType), unitId: String(row.unitId), sourceUnitId: row.sourceUnitId == null ? null : String(row.sourceUnitId), kind: row.kind as CostKind, qty: Number(row.qty),
  costMinor: row.costMinor == null ? null : BigInt(String(row.costMinor).split('.')[0])
})
