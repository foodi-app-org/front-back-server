import type { CategoryTaxInput, ProductTaxInput, ResolvedLineTax } from '@modules/taxes/domain/resolve-line-tax'
import type { SoldTaxSnapshot } from '@modules/taxes/domain/sale-tax-snapshot'
import type { TaxProfile } from '@modules/taxes/domain/tax-profile'
import type { LineTax, TaxSummaryRow } from 'exact-cart-totals'
import type { SaleSettlement } from 'exact-cart-totals'

import type { FinancialSaleRequest } from '../sale-payment-registration'
import type { PricingRow } from '../sale-pricing'
import type { OptionalRule } from './optional-selection'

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
  /** Lote elegido para las unidades del producto; ausente = orden de entrada. */
  stockOrigin?: string | null
  dataExtra?: Array<{ exPid?: unknown; quantity?: unknown; [k: string]: unknown }> | null
  dataOptional?: Array<Record<string, unknown>> | null
  [k: string]: unknown
}

export type RegisterSaleCommand = FinancialSaleRequest & {
  input: SaleLineInput[]
  id?: string | null
  /** Table of the sale; '' or null = no table (takeaway, delivery, counter). */
  tableId?: string | null
  /** Open table session (tab) this sale settles; requires tableId. */
  tableSessionId?: string | null
  /** Version of the session the cashier reviewed; a concurrent change aborts the sale. */
  expectedTableSessionVersion?: number | null
  /** POS waitlist order charged by this sale (best effort, same transaction). */
  pendingSaleId?: string | null
  /** Version of the waitlist order the cashier has on screen; a concurrent change aborts the sale. */
  expectedPendingSaleVersion?: number | null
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

/** `canApproveDiscount` (D-12): dueño u `orders.approve`. Ausente = no (seguro por defecto). */
export type SaleActor = { userId: string | null; canApproveDiscount?: boolean }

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

/** The table as stored in the sale (snapshot) and in realtime events. */
export type SaleTable = { tableId: string; tableName: string; section: string | null }

/** A line actually sold, used to check that the sale settles exactly the session's consumption. */
export type SettledLine = {
  pId: string
  quantity: number
  extras: Array<{ exPid: string; quantity: number }>
}

/** Settles an open table session inside the sale transaction. */
export interface TableSessionSettlement {
  /**
   * BEFORE any stock decrement: checks the tab belongs to `tableId` and is active and
   * consumes its inventory reservations, so the sale uses the units the tab committed.
   */
  consume(input: { sessionId: string; tableId: string }, tx: Tx): Promise<{ openedAt: string } | void>
  /**
   * Every table a grouped tab serves ("Mesa 1 + Mesa 4"), for the sale's table snapshot; null when the
   * tab serves one table. Read right after `consume`, before `settle` frees the group.
   */
  groupName?(sessionId: string, tx: Tx): Promise<string | null>
  /** Whether the table has an open tab (a direct sale on it must be charged through the tab). */
  hasOpenTab?(tableId: string, tx: Tx): Promise<boolean>
  /**
   * Locks the session, checks it belongs to `tableId`, is OPEN/PAYMENT_PENDING, matches
   * `expectedVersion` and that `lines` are exactly its active items, then closes it with the sale.
   * Throws a business error (with code) otherwise; the whole sale rolls back.
   */
  settle(input: {
    sessionId: string
    tableId: string
    expectedVersion: number | null
    saleId: string
    saleReference: string
    /** Authoritative checkout total of the sale (decimal COP), stored on the tab. */
    saleTotal: string | null
    lines: SettledLine[]
    actorId: string | null
  }, tx: Tx): Promise<{ version: number; events?: SettlementEvent[] }>
}

/** Audit events written by the settlement (published after commit with the SAME ids). */
/** `tableId`: the table the event is about when it is not the sale's (a joined table freed by the sale). */
export type SettlementEvent = { eventId: string; type: string; version: number; occurredAt: string; tableId?: string }

/** Post-commit notification that a sale was registered on a table. Must never throw. */
export type TableSaleEvent = {
  storeId: string
  tableId: string
  sessionId: string | null
  saleId: string
  saleReference: string
  version: number | null
  actorId: string | null
  /** Persisted events of the tab settlement, to publish with their own ids. */
  sessionEvents?: SettlementEvent[]
}

/** Cash/payment evidence for a sale. Null when cash management is disabled for the store. */
export interface SalePaymentPort {
  findVerifiedReplay(): Promise<{ stPId: string } | null>
  prepare(tx: Tx): Promise<PreparedPayment>
  record(prepared: PreparedPayment, saleId: string, checkoutTotal: unknown, change: unknown, settlement: SaleSettlement): Promise<void>
}

/** Condiciones con las que se cobró una línea, leídas de la venta guardada. */
export interface SoldLineTerms {
  unitPrice: number
  tax: LineTax | null
  taxSource: string | null
  eaId: string | null
  /** Precio cobrado de cada complemento que ya traía la línea. */
  extraPrices: ReadonlyMap<string, number>
}

export interface RegisterSaleDeps {
  storeId: string
  financialEnabled: boolean
  /** Builds the payment registration (authorizing the cashier). Only called when financialEnabled. */
  createPayment(): SalePaymentPort
  runInTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>
  storeExists(): Promise<boolean>
  /** D-12: StoreSettings.maxDiscountPercent; ausente = DEFAULT_MAX_DISCOUNT_PERCENT. */
  maxDiscountPercent?(): Promise<number>
  orders: {
    findByReference(pCodeRef: string): Promise<ServiceResult<PersistedSale>>
    create(sale: Record<string, unknown>, tx: Tx): Promise<ServiceResult<PersistedSale>>
  }
  lookups: {
    concludedStatusId(): Promise<string | undefined>
    defaultClientId(): Promise<string | undefined>
    /** Locks the client of the sale and tells whether it was deleted (an unknown id is not: legacy sales). */
    clientDeleted?(clientId: string, tx: Tx): Promise<boolean>
  }
  catalog: {
    /** Takes a write lock on each product, in the given order, as the transaction's first statements. */
    lockProducts(pIds: readonly string[], tx: Tx): Promise<void>
    /** Locks every extra of the sale (sorted), right after the products: same global order as table orders. */
    lockExtras?(exPids: readonly string[], tx: Tx): Promise<void>
    /** taxCode/priceIncludesTax/vat: configuración fiscal del producto bloqueado (TAX-2.3; ausentes = hereda la tienda). */
    getProduct(pId: string, tx: Tx): Promise<{ unitPrice: number; name?: string; taxCode?: string | null; priceIncludesTax?: boolean | null; vat?: unknown; category?: (CategoryTaxInput & { eaId?: string | null }) | null }>
    getExtras(pId: string, selections: readonly { exPid?: unknown; quantity?: unknown }[], tx: Tx): Promise<CatalogExtra[]>
    readSoldRows(shoppingCartRefCode: string, pCodeRef: string, tx: Tx): Promise<PricingRow[]>
    /** Reglas mín/máx de las listas de adicionales activas (con opciones) del producto. */
    getOptionalRules?(pId: string, tx: Tx): Promise<OptionalRule[]>
  }
  /**
   * TAX-2.3. Ausente (tests/llamadores legacy) = venta sin impuestos, idéntica a la anterior.
   * resolveLineTax devuelve null cuando la tienda no tiene impuestos activos.
   */
  taxes?: {
    /** `at`: instante de la venta (mismo que resuelve las líneas). */
    loadProfile(at?: Date): Promise<TaxProfile>
    /** R5.01: `category` = impuesto/actividad de la categoría del producto (jerarquía de 4 niveles). */
    resolveLineTax(input: { product: ProductTaxInput; category?: CategoryTaxInput | null; store: TaxProfile; at: Date }): ResolvedLineTax | null
    recordLineTaxes(lines: ReadonlyArray<{ soldPid: string; pCodeRef: string; snapshot: SoldTaxSnapshot }>, tx: Tx): Promise<void>
    /** R5.04: `eaId` por fila = actividad común a las líneas de esa tarifa (null = mixta o sin actividad). */
    recordSaleTaxLines(input: { saleId: string; pCodeRef: string; idStore: string; rows: ReadonlyArray<TaxSummaryRow & { eaId?: string | null }> }, tx: Tx): Promise<void>
  }
  /** F13: recetas versionadas. Un plato con receta no controla stock: se descuentan y costean sus insumos. */
  recipes?: {
    ingredientsOf(productIds: readonly string[], tx: Tx): Promise<string[]>
    explode(productId: string, quantity: number, tx: Tx): Promise<Array<{ ingredientId: string; ingredientName: string; qty: number; recipeId: string }> | null>
  }
  /** F11: costo de ventas (valoración al promedio y asiento SALE_COST) en la transacción de la venta. */
  costing?: {
    issue(unit: { unitType: 'PRODUCT' | 'EXTRA'; unitId: string }, quantity: number, saleRef: string, tx: Tx, recipe?: { productId: string; recipeId: string }): Promise<void>
    post(input: { saleRef: string; saleId: string; actorId: string }, tx: Tx): Promise<void>
  }
  /**
   * Corrección de una venta: la línea que viene de la versión anterior conserva el precio, el impuesto y los complementos
   * con los que se cobró. Solo la arma el servidor (nunca el cliente). null = línea nueva, al precio del catálogo.
   */
  soldLine?(index: number): SoldLineTerms | null
  stock: {
    /** `source`: documento de origen para el kardex (2.4): la referencia de la venta. */
    decrementProduct(pId: string, quantity: number, tx: Tx, source?: { type: string; id: string; stockOrigin?: string | null }): Promise<void>
    decrementExtra(exPid: string, quantity: number, tx: Tx, source?: { type: string; id: string }): Promise<void>
    /** Lo que pedirá cada línea de la venta, antes de descontar la primera: ninguna toma el lote que otra eligió. */
    announceDemands?(demands: ReadonlyArray<{ pId: string; quantity: number; stockOrigin: string | null }>, tx: Tx): void
  }
  cart: {
    createLine(line: Record<string, unknown>, tx: Tx): Promise<ServiceResult<{ pId?: string; shoppingCartId?: string | number }>>
    createSoldExtras(extras: Record<string, unknown>[], tx: Tx): Promise<ServiceResult<unknown>>
    createSoldOptionals(optionals: Record<string, unknown>[], tx: Tx): Promise<ServiceResult<unknown>>
  }
  tables: {
    /** An ACTIVE table of this tenant (the tenant comes from the session, never the client), or null. */
    findActive(tableId: string, tx: Tx): Promise<SaleTable | null>
  }
  /**
   * Subscription verdicts evaluated by the caller before the transaction (absent = never restricts).
   * `newSale` blocks a new sale. Charging an open tab or waitlist order goes through `settleOrder(openedAt)`
   * instead (opened before the cutoff, within the grace; always without a permit); consume/complete abort the sale unless it is open.
   */
  license?: { newSale: string | null; settleOrder: (openedAt: Date) => string | null }
  /** Absent when table sessions are not wired (tests, legacy callers): a session id is then rejected. */
  tableSessions?: TableSessionSettlement
  /**
   * Marks the charged waitlist order COMPLETED inside the sale transaction. Aborts the sale when the order does
   * not exist (NOT_FOUND), is already closed by another sale or cancelled (CLOSED) or belongs to another employee
   * (FORBIDDEN); a retry of the same sale is idempotent. The license exemption relies on these aborts.
   * `discountSavedBy` (D-12 R2): quién guardó la cortesía/descuento en el pendiente; null si no tenía.
   * `openedAt`: creación de la orden (gracia de la licencia).
   */
  pendingSales?: { complete: (input: { id: string, saleReference: string, actorId: string, expectedVersion?: number | null }, tx: Tx) => Promise<{ discountSavedBy: string | null, openedAt?: string } | void> }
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
  /** Called only after commit, for sales registered on a table. Must never throw. */
  publishTableSale?(event: TableSaleEvent): Promise<void>
  /** Called only after commit of a new sale (never on a replay). Must not throw nor block. */
  notifySale?(sale: { idStore: string; pCodeRef: string; total: string }): void
  /** Anota la obligación de documento electrónico dentro de la transacción de la venta (outbox fiscal). */
  recordFiscalIntent?(sale: { saleId: string; reference: string }, tx: unknown): Promise<void>
}
