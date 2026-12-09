import { kardexBalanceSql } from '../persistence/kardex-rollup'

/**
 * R7.01 (INV-12): kardex conciliable. Un producto cuadra cuando `stock` = Σ `delta` de su
 * `stock_history`. Lo usan la query `stockReconciliation` y la migración de saldo de apertura.
 */
export interface StockReconciliationRow {
  pId: string
  pName: string | null
  manageStock: boolean
  stock: number
  kardex: number
  /** stock − Σ delta (positivo: faltan entradas en el kardex). */
  difference: number
}

/**
 * Reemplazos de `stockReconciliationQuery`: solo productos con control de inventario y no
 * archivados (`StateProduct.ARCHIVED`), igual que el alta, que solo escribe con `manageStock`.
 */
export const STOCK_RECONCILIATION_REPLACEMENTS = { managed: true, archived: -1 } as const

/**
 * Productos principales gestionados cuyo stock no cuadra con su kardex. `pId` es UUID en
 * `product_models` y STRING(36) en `stock_history` (también guarda extras): se compara como texto.
 * @param table - Nombre calificado de la tabla del tenant.
 */
export const stockReconciliationQuery = (table: (name: string) => string, options: { rollup?: boolean } = {}): string =>
  `SELECT p."pId",p."pName",p."manageStock",COALESCE(p."stock",0) AS "stock",COALESCE(h."kardex",0) AS "kardex"
     FROM ${table('product_models')} AS p
     LEFT JOIN (${options.rollup
       // Kardex rollup (kardex-rollup.ts): the same balance from a few rows per product.
       ? kardexBalanceSql(table)
       : `SELECT "pId",SUM("delta") AS "kardex" FROM ${table('stock_history')} GROUP BY "pId"`}) AS h
       ON h."pId"=CAST(p."pId" AS VARCHAR(36))
    WHERE p."manageStock"=:managed AND COALESCE(p."pState",1)<>:archived
      AND COALESCE(p."stock",0)<>COALESCE(h."kardex",0)
    ORDER BY p."pName",p."pId"`

export const toStockReconciliationRow = (row: Record<string, unknown>): StockReconciliationRow => {
  const stock = Number(row.stock ?? 0)
  const kardex = Number(row.kardex ?? 0)
  const managed = row.manageStock === null || row.manageStock === undefined || row.manageStock === true || Number(row.manageStock) === 1

  return {
    pId: String(row.pId),
    pName: row.pName === null || row.pName === undefined ? null : String(row.pName),
    manageStock: managed,
    stock,
    kardex,
    difference: stock - kardex
  }
}

/**
 * Movimiento de apertura que deja la diferencia en 0. Entrada positiva = RESTOCK `initial`
 * (mismo precedente que el alta); negativa = ADJUST (un RESTOCK no resta).
 */
export const openingBalanceMovement = (row: StockReconciliationRow): { delta: number; type: 'RESTOCK' | 'ADJUST'; meta: Record<string, unknown> } | null => {
  if (row.difference === 0) return null
  const meta = { reason: 'opening-balance', stock: row.stock, kardex: row.kardex }

  return row.difference > 0
    ? { delta: row.difference, type: 'RESTOCK', meta: { ...meta, initial: true } }
    : { delta: row.difference, type: 'ADJUST', meta }
}
