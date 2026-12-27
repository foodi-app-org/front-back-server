import type { BucketAssigner } from '../../domain/metrics/metric-sources'
import { loadLedgerFlow } from './ledger-entry-flow'

/**
 * Asientos que mueven el costo de ventas sin ser una venta ni su devolución: la factura del proveedor que llega con
 * otro precio cuando parte ya se vendió, la nota crédito o devolución al proveedor que agota la existencia, y la
 * anulación de cualquiera de ellas. Un origen nuevo se agrega aquí (la simulación del POS avisa si aparece otro).
 */
export const PURCHASE_COST_SOURCES = ['SUPPLIER_INVOICE', 'SUPPLIER_CREDIT_NOTE', 'PURCHASE_RETURN', 'REVERSAL'] as const

/** Lo que esos asientos suman o restan al costo de ventas, por intervalo. */
export const loadPurchaseCostAdjustments = async (storeId: string, buckets: BucketAssigner): Promise<Map<string, bigint>> =>
  await loadLedgerFlow(storeId, buckets, { where: () => 'e."sourceType" IN (:sources) AND a."type" = \'COST\'', params: { sources: [...PURCHASE_COST_SOURCES] } })
