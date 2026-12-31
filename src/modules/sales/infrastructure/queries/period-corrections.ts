import { saleViewsOf, soldUnitsOf } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { ORIGINAL_MINOR_SQL } from '../persistence/sale-amounts.sql'

type ReadPort = Parameters<typeof saleViewsOf>[0] & Parameters<typeof soldUnitsOf>[0]

/** Versión de una venta que una corrección de contenido reemplazó: lo que sale de los indicadores brutos. */
export interface PeriodCorrection {
  saleId: string
  /** ISO-8601; instante de la corrección (el de su devolución interna). */
  confirmedAt: string
  /** Mercancía de la versión reemplazada. */
  amountMinor: bigint
  taxMinor: bigint
  discountMinor: bigint
  /** Precio de lista de la versión reemplazada, antes del descuento. */
  listMinor: bigint
  units: number
  /** Mercancía de la versión que quedó vigente. */
  newMinor: bigint
}

const minor = (value: unknown): bigint => BigInt(String(value ?? 0).split('.')[0])
const positiveMinor = (column: string): string => `CAST(ROUND(100 * CASE WHEN COALESCE(${column}, 0) < 0 THEN 0 ELSE COALESCE(${column}, 0) END) AS BIGINT)`

/**
 * Devolución interna de una corrección de contenido. No es una devolución del cliente: la venta se registró de nuevo con
 * lo correcto, así que los indicadores la cuentan una sola vez. El libro y el kardex conservan ambos movimientos.
 * `corrections`: tabla `sale_corrections` ya calificada; `refundId`: expresión con el id de la devolución.
 */
export const isCorrectionRefundSql = (corrections: string, refundId: string): string =>
  `EXISTS (SELECT 1 FROM ${corrections} k WHERE k."refundId" = ${refundId} AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED')`

/** Correcciones de contenido aplicadas en [startAt, endAt). Son pocas: se leen una a una desde `sale_corrections`. */
export async function periodCorrections (tx: ReadPort, storeId: string, range: { startAt: string, endAt: string }): Promise<PeriodCorrection[]> {
  const rows = await tx.query<{ saleId: string, resultSaleId: string, confirmedAt: string | Date, amountMinor: number | string, taxMinor: number | string | null }>(
    `SELECT k."saleId" AS "saleId", k."resultSaleId" AS "resultSaleId", r."confirmedAt" AS "confirmedAt", r."amountMinor" AS "amountMinor",
        (SELECT COALESCE(SUM(COALESCE(i."taxAmountMinor", 0)), 0) FROM ${tx.table('sale_refund_items')} i WHERE i."refundId" = r."id") AS "taxMinor"
      FROM ${tx.table('sale_corrections')} k
      INNER JOIN ${tx.table('sale_refunds')} r ON r."id" = k."refundId"
      WHERE k."idStore" = :store AND k."kind" = 'CONTENT' AND k."status" = 'APPLIED' AND r."status" = 'COMPLETED'
        AND r."confirmedAt" >= :startAt AND r."confirmedAt" < :endAt`,
    { store: storeId, startAt: new Date(range.startAt).toISOString(), endAt: new Date(range.endAt).toISOString() })

  if (!rows.length) return []
  const originals = rows.map(row => row.saleId)
  const sales = await tx.query<{ saleId: string, originalMinor: number | string, discountMinor: number | string, listMinor: number | string }>(
    `SELECT o."stPId" AS "saleId", ${ORIGINAL_MINOR_SQL} AS "originalMinor", ${positiveMinor('o."discountAmount"')} AS "discountMinor", ${positiveMinor('o."totalProductsPrice"')} AS "listMinor"
      FROM ${(await saleViewsOf(tx)).orders} o WHERE o."stPId" IN (:ids)`,
    { ids: [...new Set([...originals, ...rows.map(row => row.resultSaleId)])] })
  const byId = new Map(sales.map(sale => [sale.saleId, sale]))
  const units = await soldUnitsOf(tx, originals)

  return rows.map(row => ({
    saleId: row.saleId,
    confirmedAt: new Date(row.confirmedAt).toISOString(),
    amountMinor: minor(row.amountMinor),
    taxMinor: minor(row.taxMinor),
    discountMinor: minor(byId.get(row.saleId)?.discountMinor),
    listMinor: minor(byId.get(row.saleId)?.listMinor),
    units: units.get(row.saleId) ?? 0,
    newMinor: minor(byId.get(row.resultSaleId)?.originalMinor)
  }))
}
