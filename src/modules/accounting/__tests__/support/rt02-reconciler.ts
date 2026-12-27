/**
 * RT-02 (red team): reconciliador INDEPENDIENTE del módulo contable. SQL propio, sin importar
 * accounting-queries ni posting-rules: lee las tablas operativas (ventas, pagos, impuestos,
 * devoluciones, movimientos de caja) y el diario, y devuelve cada inconsistencia por categoría.
 * Solo lectura. Pensado para SQLite (tablas "<tenant>.<tabla>").
 */
export type Query = (sql: string, replacements?: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>

export interface ReconcileReport {
  salesWithoutEntry: string[]
  entriesWithoutSale: string[]
  paymentsWithoutSale: string[]
  taxesWithoutDocument: string[]
  refundsWithoutEntry: string[]
  movementsWithoutSource: string[]
  cancelledSalesWithEntry: string[]
  otherTenant: string[]
  duplicates: string[]
  unbalancedEntries: string[]
  paymentAmountMismatch: string[]
}

export const EMPTY_REPORT: ReconcileReport = {
  salesWithoutEntry: [], entriesWithoutSale: [], paymentsWithoutSale: [], taxesWithoutDocument: [], refundsWithoutEntry: [],
  movementsWithoutSource: [], cancelledSalesWithEntry: [], otherTenant: [], duplicates: [], unbalancedEntries: [], paymentAmountMismatch: []
}

/** Movimientos de caja que el diario NO contabiliza por sí mismos (los cubre el asiento del pago). */
const PAYMENT_LINKED = ['SALE_CASH', 'REFUND_CASH']
const ORDER_STATE_REJECTED = 5

export async function reconcile (q: Query, tenant: string, store: string): Promise<ReconcileReport> {
  // ADR-P10: sales are read through the light-history projections, under the former names.
  const views = await (require('../../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(tenant)
  const projected: Record<string, string> = { orders_statuses: views.orders, sale_tax_lines: views.taxLines, shopping_carts: views.carts, product_models_sold: views.sold }
  const T = (name: string) => projected[name] ?? `"${tenant}.${name}"`
  const ids = async (sql: string): Promise<string[]> => (await q(sql, { store })).map(row => String(row.id)).sort()
  // Un cobro corregido contra un turno cerrado va a la cuenta de su faltante o sobrante, no a la de efectivo.
  const varianceAccounts = `(SELECT m."accountId" FROM ${T('accounting_mappings')} m WHERE m."idStore"=:store AND m."concept" IN ('CASH_OVER_SHORT','CASH_SURPLUS'))`
  const collectionAccounts = `(SELECT m."accountId" FROM ${T('accounting_mappings')} m WHERE m."idStore"=:store AND m."concept" LIKE 'COLLECTION_%')`
  // Medio de pago corregido: el cobro anterior queda CANCELLED con su asiento, y el asiento SALE_CORRECTION lo compensa.
  const corrected = `(p."status"='CANCELLED' AND EXISTS (SELECT 1 FROM ${T('journal_entry_lines')} k JOIN ${T('journal_entries')} x ON x."id"=k."entryId"
    WHERE x."idStore"=:store AND x."sourceType"='SALE_CORRECTION' AND k."paymentId"=p."id" AND k."creditMinor"=p."settlementAmountMinor"))`

  return {
    // 1. Venta con cobro confirmado > 0 sin ninguna línea de asiento SALE_PAYMENT que la referencie.
    salesWithoutEntry: await ids(`
      SELECT DISTINCT p."saleId" AS id FROM ${T('sale_payments')} p
      WHERE p."idStore"=:store AND p."direction"='COLLECTION' AND p."status"='CONFIRMED' AND p."amountAppliedMinor" > 0
        AND NOT EXISTS (SELECT 1 FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
                        WHERE e."idStore"=:store AND e."sourceType"='SALE_PAYMENT' AND l."saleId"=p."saleId")`),
    // 2. Asiento de venta cuyo origen no es un cobro confirmado, o cuyas líneas apuntan a una venta inexistente.
    entriesWithoutSale: await ids(`
      SELECT e."id" AS id FROM ${T('journal_entries')} e
      WHERE e."idStore"=:store AND e."sourceType"='SALE_PAYMENT'
        AND (NOT EXISTS (SELECT 1 FROM ${T('sale_payments')} p WHERE p."id"=e."sourceId" AND p."idStore"=:store
                         AND p."direction"='COLLECTION' AND (p."status"='CONFIRMED' OR ${corrected}))
          OR EXISTS (SELECT 1 FROM ${T('journal_entry_lines')} l WHERE l."entryId"=e."id"
                     AND (l."saleId" IS NULL OR NOT EXISTS (SELECT 1 FROM ${T('orders_statuses')} s WHERE s."stPId"=l."saleId" AND s."idStore"=:store))))`),
    // 3. Pago sin venta.
    paymentsWithoutSale: await ids(`
      SELECT p."id" AS id FROM ${T('sale_payments')} p
      WHERE p."idStore"=:store AND NOT EXISTS (SELECT 1 FROM ${T('orders_statuses')} s WHERE s."stPId"=p."saleId" AND s."idStore"=:store)`),
    // 4. Impuesto sin documento: snapshot fiscal huérfano, o línea de impuesto del diario sin venta.
    taxesWithoutDocument: await ids(`
      SELECT 'snapshot:' || t."saleId" AS id FROM ${T('sale_tax_lines')} t
      WHERE t."idStore"=:store AND NOT EXISTS (SELECT 1 FROM ${T('orders_statuses')} s WHERE s."stPId"=t."saleId" AND s."idStore"=:store)
      UNION
      SELECT 'ledger:' || l."id" AS id FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
      WHERE e."idStore"=:store AND e."sourceType" IN ('SALE_PAYMENT','REFUND_PAYMENT') AND l."saleId" IS NULL
        AND l."accountId" IN (SELECT m."accountId" FROM ${T('accounting_mappings')} m WHERE m."idStore"=:store AND m."concept" LIKE 'TAX_PAYABLE_%')`),
    // 5. Devolución confirmada con dinero sin asiento REFUND_PAYMENT.
    refundsWithoutEntry: await ids(`
      SELECT p."id" AS id FROM ${T('sale_payments')} p
      WHERE p."idStore"=:store AND p."direction"='REFUND' AND p."status"='CONFIRMED' AND p."amountAppliedMinor" > 0
        AND NOT EXISTS (SELECT 1 FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='REFUND_PAYMENT' AND e."sourceId"=p."id")`),
    // 6. Movimientos: asiento CASH_MOVEMENT sin movimiento, movimiento propio sin asiento, o SALE_CASH sin pago.
    movementsWithoutSource: await ids(`
      SELECT 'entry:' || e."sourceId" AS id FROM ${T('journal_entries')} e
      WHERE e."idStore"=:store AND e."sourceType"='CASH_MOVEMENT'
        AND NOT EXISTS (SELECT 1 FROM ${T('cash_movements')} c WHERE c."id"=e."sourceId" AND c."idStore"=:store)
      UNION
      SELECT 'unposted:' || c."id" AS id FROM ${T('cash_movements')} c
      WHERE c."idStore"=:store AND c."paymentId" IS NULL AND c."type" NOT IN (${PAYMENT_LINKED.map(t => `'${t}'`).join(',')}) AND c."amountMinor" > 0
        AND NOT EXISTS (SELECT 1 FROM ${T('journal_entries')} e WHERE e."idStore"=:store
                        AND ((e."sourceType"='CASH_MOVEMENT' AND e."sourceId"=c."id") OR (e."sourceType"='REVERSAL' AND e."sourceId"=c."id")))
        AND NOT (c."type"='REVERSAL' AND EXISTS (SELECT 1 FROM ${T('cash_movements')} o JOIN ${T('sale_payments')} p ON p."id"=o."paymentId" WHERE o."id"=c."originalMovementId" AND o."amountMinor"=c."amountMinor" AND ${corrected}))
      UNION
      SELECT 'orphan-payment:' || c."id" AS id FROM ${T('cash_movements')} c
      WHERE c."idStore"=:store AND c."paymentId" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${T('sale_payments')} p WHERE p."id"=c."paymentId" AND p."idStore"=:store)`),
    // 7. Venta rechazada/cancelada cuyo efecto neto en las cuentas de cobro no es cero.
    cancelledSalesWithEntry: await ids(`
      SELECT s."stPId" AS id FROM ${T('orders_statuses')} s
      WHERE s."idStore"=:store AND s."pSState"=${ORDER_STATE_REJECTED}
        AND (SELECT COALESCE(SUM(l."debitMinor"),0) - COALESCE(SUM(l."creditMinor"),0) FROM ${T('journal_entry_lines')} l
             WHERE l."saleId"=s."stPId" AND l."accountId" IN ${collectionAccounts}) <> 0`),
    // 8. Otro tenant: línea/asiento/cuenta de otra tienda en el diario de esta.
    otherTenant: await ids(`
      SELECT 'entry:' || e."id" AS id FROM ${T('journal_entries')} e WHERE e."idStore"<>:store
      UNION SELECT 'line:' || l."id" AS id FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
        WHERE l."idStore"<>e."idStore"
      UNION SELECT 'account:' || l."id" AS id FROM ${T('journal_entry_lines')} l JOIN ${T('accounting_accounts')} a ON a."id"=l."accountId"
        WHERE a."idStore"<>l."idStore"
      UNION SELECT 'payment:' || p."id" AS id FROM ${T('sale_payments')} p JOIN ${T('orders_statuses')} s ON s."stPId"=p."saleId"
        WHERE s."idStore"<>p."idStore"`),
    // 9. Duplicados: un pago debitado en más de un asiento, o una venta con más de un asiento de cobro.
    duplicates: await ids(`
      SELECT 'payment:' || l."paymentId" AS id FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
      WHERE e."idStore"=:store AND e."sourceType"='SALE_PAYMENT' AND l."paymentId" IS NOT NULL AND l."debitMinor" > 0
        AND l."accountId" IN ${collectionAccounts}
      GROUP BY l."paymentId" HAVING COUNT(DISTINCT e."id") > 1
      UNION
      SELECT 'sale:' || l."saleId" AS id FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
      WHERE e."idStore"=:store AND e."sourceType"='SALE_PAYMENT' AND l."saleId" IS NOT NULL
      GROUP BY l."saleId" HAVING COUNT(DISTINCT e."id") > 1
      UNION
      SELECT 'reversal:' || e."reversalOf" AS id FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."reversalOf" IS NOT NULL
      GROUP BY e."reversalOf" HAVING COUNT(*) > 1`),
    // 10. Asiento descuadrado o con menos de dos líneas.
    unbalancedEntries: await ids(`
      SELECT e."id" AS id FROM ${T('journal_entries')} e LEFT JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id"
      WHERE e."idStore"=:store GROUP BY e."id"
      HAVING COALESCE(SUM(l."debitMinor"),0) <> COALESCE(SUM(l."creditMinor"),0) OR COUNT(l."id") < 2`),
    // 11. Débito a la cuenta de cobro del pago ≠ efectivo/valor liquidado del pago.
    paymentAmountMismatch: await ids(`
      SELECT p."id" AS id FROM ${T('sale_payments')} p
      WHERE p."idStore"=:store AND p."direction"='COLLECTION' AND p."status"='CONFIRMED' AND p."settlementAmountMinor" > 0
        AND (SELECT COALESCE(SUM(l."debitMinor"),0) FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
             WHERE e."idStore"=:store AND e."sourceType" IN ('SALE_PAYMENT','SALE_CORRECTION') AND l."paymentId"=p."id" AND (l."accountId" IN ${collectionAccounts} OR (e."sourceType"='SALE_CORRECTION' AND l."accountId" IN ${varianceAccounts})))
            <> p."settlementAmountMinor"`)
  }
}
