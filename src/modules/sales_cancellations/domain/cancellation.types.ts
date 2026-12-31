/**
 * Cancellation of a PAID sale means refunding all REMAINING MERCHANDISE.
 * It never erases the historical sale. No provider-side payment is inferred.
 */
export type CancellationDisposition = 'RESTOCK' | 'DAMAGED' | 'NO_STOCK'
export type CancellationStatus =
  | 'NOT_CONCLUDED'
  | 'RECONCILIATION_REQUIRED'
  | 'UNSUPPORTED_PAYMENT'
  | 'CHARGES_REQUIRE_MANUAL_RECONCILIATION'
  | 'PENDING_OTHER_REFUND'
  | 'ELIGIBLE'
  | 'PENDING_EXTERNAL'
  | 'FINANCIALLY_CANCELLED'
  | 'ALREADY_REFUNDED'
  | 'PENDING_WITHDRAWN'
  | 'ORDER_REJECTED'

export interface CancelSaleInput {
  saleReference: string
  reason: string
  idempotencyKey: string
  disposition: CancellationDisposition
  cashSessionId?: string | null
  /** Optional disposition per remaining sold line; must cover ALL remaining lines. */
  lineDispositions?: Array<{ shoppingCartId: string; disposition: CancellationDisposition }> | null
  /** Efectivo cotizado que vio el cajero; la devolución se rechaza si cambió. */
  expectedCashMinor?: string | null
  /**
   * Propina + domicilio que el operador confirmó que NO se devuelven (= excludedChargesMinor de la vista).
   * Obligatorio solo si la venta tiene esos cargos.
   */
  retainedChargesMinor?: string | null
}
export interface CompleteExternalCancellationInput {
  refundId: string
  /** Comprobante del proveedor; opcional (null si no existe). */
  externalReference?: string | null
  externallyVerified: boolean
  idempotencyKey: string
}
/** Evidencia del extracto/portal del proveedor (tarjeta, transferencia, billetera) que liquida la devolución. */
export interface VerifyProviderSettlementInput {
  operationId: string
  providerReference: string
  /** Importe liquidado por el proveedor, en unidades mínimas; debe igualar el de la devolución. */
  settledAmountMinor: string
  /** Fecha de liquidación según el proveedor (ISO 8601). */
  settledAt: string
}
export interface RegisterCreditNoteInput {
  operationId: string
  documentReference: string
  issuedAt: string
}
/** Operación que todavía requiere a una persona (bandeja de seguimiento). */
export interface CancellationFollowUp {
  operationId: string
  saleReference: string
  kind: string
  phase: string
  fiscalStatus: string
  providerVerified: boolean
  refundId: string | null
  requestedAt: string
  updatedAt: string
  /** Siguiente acción: VERIFY_PROVIDER | ISSUE_CREDIT_NOTE | CONFIRM_EXTERNAL | RECOVER | MANUAL_REVIEW */
  nextAction: string
}
export interface WithdrawSaleCancellationInput {
  refundId: string
  reason: string
  idempotencyKey: string
}
export interface SalePaymentRead {
  id: string
  kind: string
  direction: string
  status: string
  amountAppliedMinor: string
  settlementAmountMinor: string
  originalCashVerified: boolean
}
/** Snapshot financiero del domicilio de la venta (sale_deliveries); solo presentación. */
export interface SaleDeliveryRead { mode: string; externalChargeMinor: string; thirdPartyPayableMinor: string; merchantCostMinor: string | null }
export interface SaleCancellationSnapshot {
  /** null: venta sin snapshot de domicilio (anterior a las modalidades). */
  delivery?: SaleDeliveryRead | null
  saleId: string
  saleReference: string
  historicalState: number
  merchandiseNetMinor: string | null
  deliveryMinor: string | null
  tipMinor: string | null
  payments: SalePaymentRead[]
}
export interface CancellationRefund {
  id: string
  saleId: string
  saleReference: string
  status: 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
  scope: 'FULL_REMAINING' | 'SELECTED'
  cashSessionId: string | null
  idempotencyKey: string
  reason: string
  amountMinor: string
  paymentId: string | null
  requestedAt: string
  requestedBy: string
  confirmedAt: string | null
  /** Reparto por medio de una venta mixta; vacío si se pagó con uno solo. */
  legs?: Array<{ paymentKind: string; amountMinor: string; paymentId: string | null }>
  items: Array<{ shoppingCartId: string; quantity: number; disposition: CancellationDisposition }>
}
/** Base e impuesto por código y tarifa (presentación; vacío en ventas sin snapshot fiscal). */
export interface CancellationTaxPortion { taxCode: string; rate: string; baseMinor: string; taxMinor: string }
export interface CancellationAccount {
  /** Base e impuesto de lo ya devuelto (confirmado), por tarifa. */
  confirmedTaxes?: CancellationTaxPortion[]
  commercialStatus: string
  originalMerchandiseMinor: string
  confirmedRefundMinor: string
  pendingRefundMinor: string
  effectiveMerchandiseMinor: string
  verified: boolean
  issues: string[]
  kardexVerified: boolean
  stockIssues: string[]
  lines: Array<{
    shoppingCartId: string
    productName: string
    soldQuantity: number
    returnedQuantity: number
    reservedQuantity: number
    remainingQuantity: number
    expectedRestockedQuantity: number
    restockedQuantity: number
    restockVerified: boolean
    extras: Array<{
      catalogId: string
      name: string
      soldQuantity: number
      expectedRestockedQuantity: number
      restockedQuantity: number
      restockVerified: boolean
    }>
  }>
}
/** A payment's cash-movement evidence (0, 1 or multiple rows). */
export interface CancellationCashProof {
  refundId: string
  refundStatus: string
  amountMinor: string
  paymentId: string | null
  paymentKind: string | null
  paymentStatus: string | null
  paymentDirection: string | null
  paymentAmountMinor: string | null
  /** Efectivo entregado (difiere del importe al revertir un cobro redondeado). */
  paymentSettlementMinor?: string | null
  movementId: string | null
  movementType: string | null
  movementDirection: string | null
  movementAmountMinor: string | null
}
export interface CancellationSettlementVerification {
  refundId: string
  accountingVerified: boolean
  providerVerified: boolean
  issues: string[]
}
/**
 * Desglose histórico del cobro, independiente de la elegibilidad: lo que la venta registró, aunque la
 * política rechace la cancelación. null = dato desconocido o no derivable; '0' = valor cero registrado.
 */
export interface SaleCancellationCharges {
  /** Medio del único cobro confirmado; null si hay 0 o varios cobros confirmados. */
  paymentKind: string | null
  confirmedCollections: number
  pendingCollections: number
  /** Importe comercial aplicado al cobro (mercancía + propina + domicilio + otros). */
  appliedMinor: string | null
  /** Dinero efectivamente recibido (en efectivo, ya redondeado a la denominación). */
  settledMinor: string | null
  /** settled - applied: negativo si el comercio absorbió redondeo (cuenta 5395). */
  roundingMinor: string | null
  merchandiseMinor: string | null
  tipMinor: string | null
  deliveryMinor: string | null
  /** Modalidad de domicilio de la venta; null sin snapshot. */
  deliveryMode?: string | null
  /** Domicilio que el cliente pagó directo al proveedor: nunca entró al cobro ni lo devuelve el comercio. */
  externalDeliveryMinor?: string | null
  /** Parte del domicilio cobrado que pertenece a un proveedor (recaudo para terceros). */
  thirdPartyDeliveryMinor?: string | null
  /** applied - mercancía - propina - domicilio: cargo sin explicar (≠ 0 es una diferencia financiera). */
  unexplainedMinor: string | null
}
/**
 * Diferencia financiera que impide automatizar la cancelación total (propina y domicilio no bloquean:
 * se conservan y se informan como cargos excluidos).
 */
export type CancellationBlockerCode =
  | 'CANCELLATION_UNEXPLAINED_CHARGE'
  | 'CANCELLATION_SETTLEMENT_MISMATCH'
export interface CancellationBlocker {
  code: CancellationBlockerCode
  /** Importe involucrado en unidades mínimas; null si no se puede determinar. */
  amountMinor: string | null
}
export interface SaleCancellationView {
  /** Impuesto contenido en lo que aún se puede devolver, por tarifa. */
  remainingTaxes?: CancellationTaxPortion[]
  /** Impuesto de las devoluciones ya confirmadas, por tarifa. */
  confirmedTaxes?: CancellationTaxPortion[]
  saleId: string
  saleReference: string
  historicalState: number
  /** Authenticated operation registry; never inferred from mutable refund.reason. */
  operationId?: string | null
  operationPhase?: string | null
  fiscalStatus?: string | null
  fiscalDocumentReference?: string | null
  fiscalIssuedAt?: string | null
  providerReference?: string | null
  providerAmountMinor?: string | null
  providerSettledAt?: string | null
  providerVerifiedAt?: string | null
  cancellationStatus: CancellationStatus
  commercialStatus: string
  canRequest: boolean
  paymentKind: string | null
  originalMerchandiseMinor: string | null
  originalCollectedMinor: string | null
  excludedChargesMinor: string | null
  confirmedRefundMinor: string | null
  pendingRefundMinor: string | null
  effectiveMerchandiseMinor: string | null
  verified: boolean
  kardexVerified: boolean
  cashVerified: boolean
  providerVerified: boolean | null
  issues: string[]
  /** Desglose histórico del cobro; null solo si la venta no se pudo leer. */
  charges: SaleCancellationCharges | null
  /** Motivos concretos con importe cuando el estado es CHARGES_REQUIRE_MANUAL_RECONCILIATION. */
  blockers: CancellationBlocker[]
  latestCancellationRefund: CancellationRefund | null
  lines: CancellationAccount['lines']
}
