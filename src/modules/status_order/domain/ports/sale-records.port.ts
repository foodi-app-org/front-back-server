import type { TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'

/**
 * Read access to persisted sales for the other modules (accounting, refunds, reports, taxes, …).
 *
 * The physical layout of a sale (header, lines, add-ons, tax breakdown, kardex) belongs to this
 * module. Other modules ask for facts through this port and never name its tables, so the
 * layout can change (lighter history tables, partitions) by replacing one adapter.
 *
 * Every method runs on the caller's port, inside the caller's transaction when it has one.
 * Money columns are returned exactly as stored (decimal strings/numbers); callers convert them
 * with the money helpers they already use.
 */
export interface SaleTaxHeaderRow {
  taxEngineVersion: unknown
  taxDeliveryTotal: unknown
  taxDeliveryCode: unknown
}

export interface SaleTaxBreakdownRow { taxCode: string | null, tax: unknown }

export interface SaleLineTaxRow { taxCode: string | null, taxAmount: unknown }

export interface SaleChargeRow { netTotal: unknown, valueDelivery: unknown, tip: unknown }

export interface UnpaidSaleRow {
  saleId: string
  reference: string
  createdAt: string | Date
  netTotal: unknown
  valueDelivery: unknown
  tip: unknown
  paymentName: string | null
  financialKind: string | null
}

export interface SaleHeaderRow {
  stPId: string
  pCodeRef: string
  netTotal: string | number | null
  totalProductsPrice: string | number | null
  shoppingCartRefCode: string
}

/** A sold line as the inventory and refund rules see it (catalog ids, not the sold-copy ids). */
export interface SoldLineRow {
  shoppingCartId: string
  soldProductId: string
  catalogProductId: string
  productName: string
  soldQuantity: number | string
}

export interface SoldExtraRow { soldProductId: string, catalogExtraId: string, extraName: string, quantity: number | string }

export interface SaleRecordsReader {
  /** Internal id of a sale from its business reference, or null if the store has no such sale. */
  saleIdByReference (tx: TransactionPort, store: string, reference: string): Promise<string | null>
  /** Fiscal header persisted with the sale (TAX-2.3), or null when the sale does not exist. */
  taxHeader (tx: TransactionPort, store: string, saleId: string): Promise<SaleTaxHeaderRow | null>
  /** Per-rate tax breakdown of the sale, ordered by code, kind and rate. */
  taxBreakdown (tx: TransactionPort, store: string, saleId: string): Promise<SaleTaxBreakdownRow[]>
  /** Fixed per-unit taxes of courtesy lines (paid by the merchant), in line order. */
  courtesyPerUnitTaxes (tx: TransactionPort, store: string, saleId: string): Promise<SaleLineTaxRow[]>
  /** What the customer was charged: net merchandise, delivery and tip, or null if the sale does not exist. */
  charges (tx: TransactionPort, store: string, saleId: string): Promise<SaleChargeRow | null>
  /**
   * Concluded store-channel sales in [from, to) with no confirmed collection recorded
   * (sold before cash management or outside it). At most `limit` rows.
   */
  concludedWithoutCollection (tx: TransactionPort, store: string, from: string, to: string, limit: number): Promise<UnpaidSaleRow[]>
  /** Header of a sale by its business reference, or null. */
  headerByReference (tx: TransactionPort, store: string, reference: string): Promise<SaleHeaderRow | null>
  /** Lines of a sale (at most `limit`). */
  soldLines (tx: TransactionPort, store: string, sale: Pick<SaleHeaderRow, 'pCodeRef' | 'shoppingCartRefCode'>, limit: number): Promise<SoldLineRow[]>
  /** Extras sold with the given lines of a sale (at most `limit`). */
  soldExtras (tx: TransactionPort, store: string, reference: string, soldProductIds: readonly string[], limit: number): Promise<SoldExtraRow[]>
  /** Sales whose status or board column is `idStatus`. */
  countInStatus (tx: TransactionPort, store: string, idStatus: string): Promise<number>
}

/** The sale reader bound to a transaction port. Fails loudly instead of silently reading nothing. */
export function salesOf (tx: TransactionPort): SaleRecordsReader {
  if (!tx.sales) throw new Error('SALE_RECORDS_UNAVAILABLE: el puerto de transacción no trae el lector de ventas')

  return tx.sales
}
