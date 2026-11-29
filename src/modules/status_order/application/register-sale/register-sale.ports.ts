import type { SaleSettlement } from 'exact-cart-totals'

import type { FinancialSaleRequest } from '../sale-payment-registration'
import type { PricingRow } from '../sale-pricing'

/**
 * Ports used by RegisterSaleUseCase. Every write receives the sale
 * transaction (`Tx`), so the whole sale commits or rolls back together.
 * The use case never sees Sequelize, GraphQL or Joi.
 */
export type Tx = unknown

export type SaleResult = {
  success: boolean
  message: string
  data?: unknown
  errors?: unknown[] | null
}

export type ValidationDetail = { message: string; path: Array<string | number>; type: string; context?: unknown }

export type SaleLineInput = {
  pId: string
  cantProducts: unknown
  free?: boolean | null
  idUser?: string | null
  comments?: string | null
  refCodePid?: string | null
  dataExtra?: Array<{ exPid?: unknown; quantity?: unknown; [k: string]: unknown }> | null
  dataOptional?: Array<Record<string, unknown>> | null
  [k: string]: unknown
}

export type RegisterSaleCommand = FinancialSaleRequest & {
  input: SaleLineInput[]
  id?: string | null
  tableId?: string | null
  shoppingCartRefCode: string
  pCodeRef: string
  discount?: unknown
  tip?: number | null
  change?: number | null
  payId?: string | null
  totalProductsPrice?: number | null
  valueDelivery?: number | null
  delivery?: unknown
  expectedCheckoutTotal?: string | null
}

export type SaleActor = { userId: string | null }

export type CatalogExtra = { exPid: string; extraName: string; extraPrice: number; quantity: number }

export type PersistedSale = { stPId?: string; id?: string; pCodeRef?: string; idStore?: string; [k: string]: unknown }
export type ServiceResult<T> = { success?: boolean; message?: string; data?: T | null } | null | undefined

export type DeliveryTerms = {
  mode: string
  providerType?: string | null
  methodId: string
  methodRevision: unknown
  policyVersion: unknown
  posChargeMinor: unknown
  externalChargeMinor: unknown
  merchantRevenueMinor: unknown
  thirdPartyPayableMinor: unknown
  merchantCostMinor: unknown
  customerFeeMinor: unknown
  providerCostMinor: unknown
  [k: string]: unknown
}
export type DeliveryQuoteInput = { expectedRevision?: unknown; [k: string]: unknown }

export interface PreparedPayment { readonly __prepared: true }

/** Cash/payment evidence for a sale. Null when cash management is disabled for the store. */
export interface SalePaymentPort {
  findVerifiedReplay(): Promise<{ stPId: string } | null>
  prepare(tx: Tx): Promise<PreparedPayment>
  record(prepared: PreparedPayment, saleId: string, checkoutTotal: unknown, change: unknown, settlement: SaleSettlement): Promise<void>
}

export interface RegisterSaleDeps {
  storeId: string
  financialEnabled: boolean
  /** Builds the payment registration (authorizing the cashier). Only called when financialEnabled. */
  createPayment(): SalePaymentPort
  runInTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>
  storeExists(): Promise<boolean>
  orders: {
    findByReference(pCodeRef: string): Promise<ServiceResult<PersistedSale>>
    create(sale: Record<string, unknown>, tx: Tx): Promise<ServiceResult<PersistedSale>>
  }
  lookups: {
    concludedStatusId(): Promise<string | undefined>
    defaultClientId(): Promise<string | undefined>
  }
  catalog: {
    /** Takes a write lock on each product, in the given order, as the transaction's first statements. */
    lockProducts(pIds: readonly string[], tx: Tx): Promise<void>
    getProduct(pId: string, tx: Tx): Promise<{ unitPrice: number }>
    getExtras(pId: string, selections: readonly { exPid?: unknown; quantity?: unknown }[], tx: Tx): Promise<CatalogExtra[]>
    readSoldRows(shoppingCartRefCode: string, pCodeRef: string, tx: Tx): Promise<PricingRow[]>
  }
  stock: {
    decrementProduct(pId: string, quantity: number, tx: Tx): Promise<void>
    decrementExtra(exPid: string, quantity: number, tx: Tx): Promise<void>
  }
  cart: {
    createLine(line: Record<string, unknown>, tx: Tx): Promise<ServiceResult<{ pId?: string; shoppingCartId?: string | number }>>
    createSoldExtras(extras: Record<string, unknown>[], tx: Tx): Promise<ServiceResult<unknown>>
    createSoldOptionals(optionals: Record<string, unknown>[], tx: Tx): Promise<ServiceResult<unknown>>
  }
  delivery: {
    validateQuote(raw: unknown): DeliveryQuoteInput
    quote(input: DeliveryQuoteInput, tx: Tx): Promise<DeliveryTerms>
    record(input: { saleId: string; saleReference: string; delivery: DeliveryQuoteInput; actor: string }, tx: Tx): Promise<void>
    getSaleDelivery(saleReference: string, tx: Tx): Promise<(DeliveryTerms & { saleId: string; idStore: string }) | null>
  }
  validation: {
    line(item: SaleLineInput, userId: string | null): ValidationDetail[] | null
    header(sale: Record<string, unknown>): { errors: ValidationDetail[] | null; value: Record<string, unknown> }
  }
  /** Called only after commit. Must never throw. */
  publishSale(order: { id: string; idStore: string; pCodeRef: string }): Promise<void>
}
