import type {
 RefundStatus,SaleRefund, SaleRefundItem, SaleRefundLeg
} from '../refund.entity'

export interface SoldRefundLine {
  lineId: string
  soldProductId: string
  productName: string
  catalogProductId: string
  soldQuantity: number
  grossMinor: bigint
  extras: { catalogExtraId: string; soldQuantity: number }[]
  /** TAX-2.5: snapshot fiscal persistido de la línea (product_models_sold); null sin impuesto. */
  tax?: { taxCode: string; rate: string; included: boolean; baseMinor: bigint; taxMinor: bigint
    /** RT-03-07: impuesto fijo por unidad (PER_UNIT): se devuelve por unidad, no prorrateado por el neto. */
    perUnit?: boolean } | null
}
export interface RefundOriginalPayment {
  id: string
  saleId: string
  sessionId: string
  payId: string
  name: string
  paymentKind: 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'DIGITAL_WALLET' | 'OTHER'
  amountAppliedMinor: bigint
  settlementAmountMinor: bigint
  policySnapshot: string
}
export interface RefundSaleSnapshot {
  id: string
  reference: string
  grossMinor: bigint
  netMinor: bigint
  /** orders_statuses.taxEngineVersion; null = venta antigua. */
  taxEngineVersion?: number | null
  lines: SoldRefundLine[]
  payment: RefundOriginalPayment
  /** Todos los pagos de una venta mixta; ausente si se pagó con un solo medio. */
  payments?: RefundOriginalPayment[]
}
export type StoredRefund = SaleRefund & { items: SaleRefundItem[], legs?: SaleRefundLeg[] }

/** Sesión de caja no cerrada, con su política ya resuelta (unidad de efectivo y conteo ciego). */
export type RefundCashSessionInfo = {
  id: string; registerId: string; registerName: string | null; status: string; openedBy: string
  expectedBalanceMinor: bigint; unitMinor: bigint; blindCountRequired: boolean
}
/** R-01: lo mínimo para encontrar y atender una devolución externa pendiente. */
export interface PendingRefundSummary {
  id: string
  saleId: string
  saleReference: string
  amountMinor: string
  reason: string
  requestedBy: string
  requestedAt: string
}

export interface RefundWork {
  loadSale(reference: string): Promise<RefundSaleSnapshot>
  lockSale(reference: string): Promise<void>
  getRefund(refundId: string): Promise<StoredRefund | null>
  findByKey(idempotencyKey: string): Promise<StoredRefund | null>
  /**
   * FV-01: ¿la clave pertenece a una cancelación que un supervisor descartó sin reembolso? Se consulta con la venta
   * ya bloqueada (`lockSale`), el mismo candado del descarte: una solicitud en curso no paga sobre una operación descartada.
   */
  refundKeyDiscarded?(idempotencyKey: string): Promise<boolean>
  listSaleRefunds(saleId: string): Promise<StoredRefund[]>
  /** R-01: devoluciones externas pendientes del comercio, la más antigua primero (solo lectura). */
  listPendingRefunds(limit: number): Promise<PendingRefundSummary[]>
  insertRefund(refund: SaleRefund, items: SaleRefundItem[], legs?: SaleRefundLeg[]): Promise<void>
  markCompleted(refundId: string, info: { paymentId: string; confirmedBy: string; confirmedAt: string; externalReference: string | null; confirmationKey: string | null; confirmationHash: string | null }): Promise<void>
  markCancelled(refundId: string, info: { cancelledBy: string; cancelledAt: string; cancelReason: string; cancelKey: string; cancelHash: string }): Promise<void>
  /** Cash movement and payment evidence inserted in SAME transaction. */
  /** physical: efectivo a entregar según la unidad del turno; por defecto el importe de la devolución. */
  settleCash(refund: SaleRefund, original: RefundOriginalPayment, actorId: string, physical?: (unitMinor: bigint) => bigint): Promise<string>
  /** Called ONLY after operator has verified actual external settlement. */
  settleExternal(refund: SaleRefund, original: RefundOriginalPayment, actorId: string, externalReference: string | null): Promise<string>
  /**
   * Venta mixta: mueve todos los tramos y los contabiliza en un solo asiento. El efectivo sale de la caja de quien pidió la
   * devolución, aunque otra persona confirme la parte electrónica. Devuelve el pago del primer tramo.
   */
  settleLegs(refund: SaleRefund, payments: readonly RefundOriginalPayment[], legs: readonly SaleRefundLeg[], actorId: string, externalReference: string | null): Promise<string>
  /** Refund-specific RESTOCK transaction with refund IDs in stock_history meta. */
  restoreStock(refund: SaleRefund, line: SoldRefundLine, refundItem: SaleRefundItem, previouslyReservedQty: number): Promise<void>
  /**
   * Corrección de una venta: vuelve lo que sigue en la venta nueva (que lo descontará otra vez) y la devolución no reintegra
   * por sí sola: los insumos de un plato y los complementos que el reparto por unidades deja fuera.
   */
  restoreForCorrection(refund: SaleRefund, input: { kind: 'PRODUCT' | 'EXTRA'; catalogId: string; quantity: number; reference: string }): Promise<void>
  /** Bloquea antes de reintegrar las filas de producto y complemento de estas líneas en orden fijo (id): sin interbloqueos. */
  lockInventory(lines: readonly SoldRefundLine[]): Promise<void>
  /** Solo lectura: unidades de catálogo que no admiten reintegro en este comercio (misma regla que restoreStock). */
  restockBlocks(units: readonly RestockUnit[]): Promise<RestockBlock[]>
  /** Moneda mínima vigente de una sesión de caja abierta del comercio. */
  cashUnit(sessionId: string): Promise<bigint>
  /** Falla si esa persona no puede entregar este efectivo desde la sesión (operador, estado, denominación o saldo). No mueve dinero. */
  assertCashDelivery(sessionId: string, actorId: string, amountMinor: bigint): Promise<void>
  /** Sesiones de caja no cerradas del comercio (getRefundCashOptions). */
  listActiveCashSessions(): Promise<RefundCashSessionInfo[]>
  /** Avisa tras el commit que el inventario cambió (el front refresca el catálogo). */
  markCatalogChanged(): void
  loadDecision(refundId: string): Promise<{ status: RefundStatus; confirmationKey: string | null; confirmationHash: string | null; cancelKey: string | null; cancelHash: string | null } | null>
}
export type RestockUnit = { kind: 'PRODUCT' | 'EXTRA'; id: string }
/** OTHER_STORE: la fila existe con otro idStore; MISSING: no existe; UNMANAGED: sin control de inventario. */
export type RestockBlockReason = 'OTHER_STORE' | 'MISSING' | 'UNMANAGED'
export type RestockBlock = RestockUnit & { reason: RestockBlockReason }
export interface SaleRefundsRepository {
  readonly idStore: string
  transaction<T>(fn: (work: RefundWork) => Promise<T>): Promise<T>
  read<T>(fn: (work: RefundWork) => Promise<T>): Promise<T>
}
