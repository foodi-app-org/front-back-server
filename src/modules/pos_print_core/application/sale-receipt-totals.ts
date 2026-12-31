/**
 * TAX-2.6: totales del ticket/WhatsApp con el mismo cálculo verificado que getOneSalesStore
 * (withPersistedLineTax → computePersistedSaleTotals → mapSaleFinancials). Sin modo legacy.
 */
import { computePersistedSaleTotals, type DeliveryFinancialTerms } from 'exact-cart-totals'
import { mapSaleFinancials } from '@modules/status_order/interfaces/graphql/mappers/sale-financials.mapper'
import { withPersistedLineTax } from '@modules/taxes/domain/sale-tax-snapshot'

import {
 buildReceiptTotals, type ReceiptTaxRow, type ReceiptTotals
} from '../domain/services/receipt-totals'
import type { ReceiptLineDetail } from '../infrastructure/adapters/helpers/receipt-printer'

export interface ReceiptSaleHeader {
  totalProductsPrice?: unknown
  discountType?: unknown
  discountValue?: unknown
  discountAmount?: unknown
  netTotal?: unknown
  discount?: unknown
  valueDelivery?: unknown
  tip?: unknown
  change?: unknown
  taxEngineVersion?: number | null
  taxIncludedTotal?: unknown
  taxAddedTotal?: unknown
  /** Persisted delivery snapshot; without it the sale settles as legacy and no external delivery is printed. */
  deliveryTerms?: DeliveryFinancialTerms | null
  deliverySnapshotIssue?: string
}

export function computeSaleReceiptTotals (
  header: ReceiptSaleHeader,
  shopping: ReadonlyArray<Record<string, unknown>>,
  taxSummary: readonly ReceiptTaxRow[] | null
): ReceiptTotals & { valid: boolean, issues: string[], lines: ReceiptLineDetail[] } {
  const persistedTax = withPersistedLineTax(shopping, header, line => line.products as Record<string, unknown> | null)
  const base = {
    totalProductsPrice: header.totalProductsPrice, discountType: header.discountType, discountValue: header.discountValue,
    discountAmount: header.discountAmount, netTotal: header.netTotal, discount: header.discount,
    valueDelivery: header.valueDelivery, tip: header.tip,
    deliveryTerms: header.deliveryTerms ?? null, deliverySnapshotIssue: header.deliverySnapshotIssue
  }
  const financials = computePersistedSaleTotals(
    persistedTax.lines as unknown as Parameters<typeof computePersistedSaleTotals>[0],
    { ...base, ...(persistedTax.taxAdded !== undefined ? { taxAdded: persistedTax.taxAdded } : {}) },
    // Per-line detail (unit price, courtesy, line discounts, extras) for the printed ticket.
    { lang: 'es', includeLines: true }
  )
  const view = mapSaleFinancials(financials, {
    ...base, change: header.change,
    taxEngineVersion: header.taxEngineVersion ?? null, taxIncludedTotal: header.taxIncludedTotal, taxAddedTotal: header.taxAddedTotal
  })

  return { ...buildReceiptTotals(view, taxSummary), valid: view.valid, issues: view.issues, lines: [...(financials.calculated?.lines ?? [])] }
}
