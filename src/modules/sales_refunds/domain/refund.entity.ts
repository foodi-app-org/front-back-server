export type RefundStatus = 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
export type RefundScope = 'FULL_REMAINING' | 'SELECTED'
export type RefundDisposition = 'RESTOCK' | 'DAMAGED' | 'NO_STOCK'

export interface SaleRefund {
  id: string
  idStore: string
  saleId: string
  originalPaymentId: string
  saleReference: string
  cashSessionId: string | null
  status: RefundStatus
  scope: RefundScope
  amountMinor: string
  reason: string
  requestedBy: string
  requestedAt: string
  idempotencyKey: string
  requestHash: string
  confirmedBy: string | null
  confirmedAt: string | null
  paymentId: string | null
  externalReference: string | null
  cancelReason: string | null
  cancelledBy: string | null
  cancelledAt: string | null
  /** TAX-2.5: versión fiscal de la venta devuelta; ausente/null = venta antigua (regla contable anterior). */
  taxEngineVersion?: number | null
}
export interface SaleRefundItem {
  id: string
  idStore: string
  refundId: string
  shoppingCartId: string
  quantity: number
  amountMinor: string
  disposition: RefundDisposition
  /** TAX-2.5 (solo ventas con versión fiscal): reparto de amountMinor = taxBaseMinor + taxAmountMinor. */
  taxCode?: string | null
  taxRate?: string | null
  taxBaseMinor?: string | null
  taxAmountMinor?: string | null
}
/** Tramo de una devolución de venta mixta; `paymentId` aparece cuando el dinero salió. */
export interface SaleRefundLeg {
  id: string
  idStore: string
  refundId: string
  originalPaymentId: string
  paymentKind: string
  position: number
  amountMinor: string
  settlementMinor: string
  paymentId: string | null
}
export interface RefundLineRequest {
  shoppingCartId: string
  quantity: number
  disposition: RefundDisposition
}
export interface RequestSaleRefundInput {
  saleReference: string
  scope: RefundScope
  defaultDisposition?: RefundDisposition | null
  items?: RefundLineRequest[] | null
  cashSessionId?: string | null
  reason: string
  idempotencyKey: string
  /** Efectivo cotizado que vio el cajero; si el servidor calcula otro, se rechaza. */
  expectedCashMinor?: string | null
}
export interface ConfirmExternalSaleRefundInput {
  refundId: string
  /** Comprobante del proveedor; opcional (null si no existe). */
  externalReference?: string | null
  externallyVerified: boolean
  idempotencyKey: string
}
export interface CancelSaleRefundInput {
  refundId: string
  reason: string
  idempotencyKey: string
}
