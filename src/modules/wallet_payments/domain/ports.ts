import type {
 AttemptEnvironment, AttemptStatus, CheckoutStatus, ProviderStatus, ReceiptStatus, WalletEnvironment, WalletMode
} from './wallet-payment'

export interface WalletCredentials { clientId: string, clientSecret: string, apiKey: string }
export interface WalletAccount {
  id: string, provider: string, environment: WalletEnvironment, version: number, status: 'ACTIVE' | 'RETIRED', payId: string
  /** Identificación del comercio ante el proveedor (`NIT_1`): el receptor del dinero. */
  merchantCode: string, clientHint: string, sealed: string, verifiedAtMs: number | null, createdBy: string, createdAtMs: number, retiredAtMs: number | null
}
/** QR fijo del comercio (modalidad manual). `qrValue` es el contenido exacto del código original: no se altera. */
export interface ManualAccount {
  id: string, provider: string, version: number, status: 'ACTIVE' | 'PAUSED' | 'RETIRED', payId: string, qrValue: string, qrName: string | null
  holderName: string, businessName: string | null, phone: string | null, businessKey: string | null
  /** Quien comprobó en su Nequi que el código le paga al comercio. Sin eso no se activa. */
  verifiedBy: string | null, verifiedAtMs: number | null, createdBy: string, createdAtMs: number, retiredAtMs: number | null
}
/** Decisiones del comercio. `advancePosting` y su cuenta las define su contador: apagado no cambia ningún asiento. */
export interface WalletSettings {
  allowPartial: boolean, requireReference: boolean, showOnDisplay: boolean, voice: boolean
  /** Quién puede confirmar un ingreso a mano: cualquiera que cobra, o solo quien aprueba finanzas. */
  confirmBy: 'COLLECT' | 'APPROVE'
  /** Minutos que un cobro sin dinero aparta el inventario. */
  holdMinutes: number, advancePosting: boolean
}
export const DEFAULT_SETTINGS: WalletSettings = { allowPartial: true, requireReference: true, showOnDisplay: true, voice: true, confirmBy: 'COLLECT', holdMinutes: 60, advancePosting: false }
export interface WalletOperator { id: string, storeId: string, canApproveDiscount: boolean, tables: 'ALL' | 'OWN', orders: 'ALL' | 'OWN', rbac?: { isOwner: boolean, employeeId?: string | null, roleId?: string | null, permissions: Record<string, string[]> } }
export interface WalletCheckout {
  /** `accountKey`: mesa o pedido en espera que cobra, si lo hay. */
  id: string, saleReference: string, accountKey: string | null, mode: WalletMode, payId: string, status: CheckoutStatus, commandHash: string, command: string, operator: string
  /** Quien lo abrió: no cambia, aunque otra persona registre la venta (`operatorId`). */
  openedBy: string, operatorId: string, sessionId: string
  saleTotalMinor: bigint, walletTotalMinor: bigint, saleId: string | null, problem: string | null, settleFailures: number, nextSettleAtMs: number | null, createdAtMs: number, updatedAtMs: number
}
export interface WalletAttempt {
  id: string, checkoutId: string, accountId: string, provider: string, environment: AttemptEnvironment, amountMinor: bigint, currency: string, status: AttemptStatus
  reference: string, qrValue: string | null, transactionId: string | null, failures: number, failingSinceMs: number | null, lastCode: string | null, nextCheckAtMs: number | null
  /** Celular del pagador, sellado y solo mientras dura el reverso. */
  sealedPhone: string | null, reversalSentAtMs: number | null, createdAtMs: number, updatedAtMs: number
}
export interface WalletReceipt { id: string, checkoutId: string, attemptId: string, externalId: string, amountMinor: bigint, status: ReceiptStatus, saleId: string | null, salePaymentId: string | null, confirmedAtMs: number, /** Quien comprobó el ingreso; null si lo confirmó el proveedor. */ confirmedBy: string | null, sessionId: string | null }
export interface WalletEvent { id: string, checkoutId: string | null, attemptId: string | null, kind: string, detail: string | null, actorId: string, incident: boolean, resolvedAtMs: number | null, resolvedBy: string | null, resolution: string | null, atMs: number }

export type GenerateResult = { kind: 'CREATED', qrValue: string, transactionId: string } | { kind: 'REJECTED' | 'UNAVAILABLE', code: string }
/** `NOT_SENT`: la conexión nunca se abrió, se puede repetir. `UNCERTAIN`: pudo ejecutarse, no se repite solo. */
export type ReverseResult = { kind: 'REVERSED' | 'REJECTED' | 'NOT_SENT' | 'UNCERTAIN', code: string }
export interface ProviderAccess { accountId: string, environment: WalletEnvironment, merchantCode: string, credentials: WalletCredentials }
export interface WalletGateway {
  probe(access: ProviderAccess): Promise<{ ok: boolean, code: string }>
  generate(access: ProviderAccess, input: { reference: string, amountMinor: bigint }): Promise<GenerateResult>
  status(access: ProviderAccess, qrValue: string): Promise<ProviderStatus>
  reverse(access: ProviderAccess, input: { qrValue: string, amountMinor: bigint, phone: string }): Promise<ReverseResult>
}

export type SettleResult = { ok: true, saleId: string } | { ok: false, message: string, /** La venta ya quedó pagada por otro medio. */ covered: boolean }
/** Registro oficial de la venta. `rehearse` lo ejecuta completo y lo revierte. */
export interface SaleSettler {
  rehearse(command: string, operator: WalletOperator, /** Medio que cobra el QR. */ payId: string, /** Cobros que este reemplaza: el ensayo cuenta sus unidades como libres, sin soltarlas. */ replaced: string[]): Promise<{ ok: boolean, message: string, code?: string }>
  settle(checkout: WalletCheckout, operator: WalletOperator): Promise<SettleResult>
}

/** Unidades de la venta apartadas mientras se espera el pago, en la transacción de quien llama. */
export interface StockHold<Tx> {
  reserve(checkout: WalletCheckout, transaction: Tx): Promise<void>
  release(checkoutId: string, transaction: Tx): Promise<void>
}
/** Dinero recibido que aún no es una venta: pasivo con el cliente, si el comercio lo contabiliza. */
export interface AdvanceBook<Tx> {
  receive(receipt: Pick<WalletReceipt, 'id' | 'amountMinor'>, actorId: string, atMs: number, transaction: Tx): Promise<void>
  close(receiptIds: readonly string[], actorId: string, atMs: number, transaction: Tx): Promise<void>
}
