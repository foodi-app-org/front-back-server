/**
 * Cobro electrónico verificado por el proveedor.
 *
 *   REQUESTING ─QR─▶ PENDING ──35──▶ APPROVED (el recibo queda retenido hasta que la venta se registra)
 *       │              │  ├─10-455─▶ CANCELLED
 *       └─▶ FAILED     │  ├─caja lo suelta─▶ RELEASED (se sigue consultando: el cliente aún puede pagarlo)
 *                      │  └─sin respuesta confirmable─▶ REVERSAL_REQUIRED ─▶ REVERSING ─▶ REVERSED
 *                      └─ evidencia que no cuadra ─▶ REVIEW ◀─reverso rechazado─ REVERSING
 *
 * Un cobro pagado cuya venta no se puede registrar también se reversa: APPROVED ─▶ REVERSING, con el recibo ya en REVIEW.
 *
 * Solo una respuesta del proveedor acredita dinero; la caja nunca envía un estado financiero.
 */
export type WalletEnvironment = 'QA' | 'PRODUCTION'
/** `MANUAL`: el cajero comprobó el ingreso en la cuenta del comercio. No viene del proveedor y nunca se presenta como tal. */
export type AttemptEnvironment = WalletEnvironment | 'MANUAL'
/** VERIFIED: QR por venta y confirmación del proveedor. MANUAL: QR fijo del comercio y confirmación de una persona. No se mezclan en un cobro. */
export type WalletMode = 'VERIFIED' | 'MANUAL'
export type AttemptStatus = 'REQUESTING' | 'PENDING' | 'RELEASED' | 'APPROVED' | 'CANCELLED' | 'FAILED' | 'REVERSAL_REQUIRED' | 'REVERSING' | 'REVERSED' | 'REVIEW'
export type CheckoutStatus = 'OPEN' | 'COMPLETED' | 'CANCELLED' | 'REVIEW'
export type ReceiptStatus = 'HELD' | 'APPLIED' | 'REVIEW' | 'REVERSED' | 'RESOLVED'

export const PROVIDER = 'NEQUI'
/** Impiden pedir otro QR para el mismo cobro. */
export const LIVE_STATUSES: readonly AttemptStatus[] = ['REQUESTING', 'PENDING', 'REVERSAL_REQUIRED', 'REVERSING']
/** Todavía pueden recibir dinero: se consultan aunque la pantalla se haya cerrado. En REVIEW solo si tiene próxima consulta (reverso rechazado). */
export const POLLED_STATUSES: readonly AttemptStatus[] = ['PENDING', 'RELEASED', 'REVERSAL_REQUIRED', 'REVERSING', 'REVIEW']
/** Desde dónde una aprobación acredita. En REVERSING ya se pidió devolver: nunca acredita. */
export const CREDITABLE_STATUSES: readonly AttemptStatus[] = ['PENDING', 'RELEASED', 'REVERSAL_REQUIRED']

export const POLL_MS = 5_000
/** La especificación no publica frecuencia ni vigencia: tras 45 min (caso de certificación) se espacia, sin declararlo vencido. */
export const SLOW_AFTER_MS = 45 * 60_000
export const SLOW_POLL_MS = 5 * 60_000
export const MAX_POLL_MS = 60_000
/** Sin confirmación por este tiempo y tantos fallos seguidos, procede el protocolo de reverso. */
export const UNCONFIRMED_FAILURES = 5
export const UNCONFIRMED_MS = 60_000
/** Un reverso sin respuesta pasado este plazo ya no la tendrá: supera los tiempos máximos de red de una solicitud con sus reintentos. */
export const REVERSAL_STALE_MS = 3 * 60_000
/** Una solicitud interrumpida antes de guardar el QR: nadie pudo verlo ni pagarlo. */
export const REQUEST_STALE_MS = 2 * 60_000

export class WalletError extends Error {
  constructor (readonly code: string, message: string) { super(message); this.name = 'WalletError' }
}
export function requireWallet (condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new WalletError(code, message)
}

/** Lo único de un error que se guarda o se registra: el mensaje de un driver puede traer la consulta con datos. */
export const safeError = (error: unknown, fallback = 'Falló la operación'): string => {
  if (error instanceof WalletError || (error instanceof Error && error.name === 'CashError')) return error.message.slice(0, 300)

  return `${fallback} (${error instanceof Error ? error.name : 'unknown'})`.slice(0, 300)
}

const DAY_MS = 24 * 60 * 60_000

/** Un QR soltado se vigila siempre, cada vez más espaciado: nunca se declara vencido. */
export const watchDelay = (ageMs: number, failures: number): number =>
  ageMs > 7 * DAY_MS ? DAY_MS : ageMs > DAY_MS ? 60 * 60_000 : nextPollDelay(ageMs, failures)

export const nextPollDelay = (ageMs: number, failures: number): number =>
  ageMs > SLOW_AFTER_MS ? SLOW_POLL_MS : Math.min(MAX_POLL_MS, POLL_MS * 2 ** Math.min(failures, 6))

/** Pesos con punto decimal y sin separador de miles; enteros sin decimales. */
export const toProviderAmount = (minor: bigint): string => {
  const cents = (minor % BigInt(100)).toString().padStart(2, '0')

  return cents === '00' ? (minor / BigInt(100)).toString() : `${minor / BigInt(100)}.${cents}`
}
/** null si el texto no es un importe exacto: nunca se redondea lo que dice el proveedor. */
export const fromProviderAmount = (value: unknown): bigint | null => {
  const [, whole, cents = ''] = (typeof value === 'string' && /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(value.trim())) || []

  return whole === undefined ? null : BigInt(whole) * BigInt(100) + BigInt(cents.padEnd(2, '0'))
}

/** Respuesta del proveedor ya interpretada. `UNKNOWN` y `UNAVAILABLE` nunca acreditan. */
export type ProviderStatus =
  | { kind: 'PAID', amountMinor: bigint | null, externalId: string | null, code: string }
  | { kind: 'PENDING', code: string }
  | { kind: 'CANCELLED', code: string }
  | { kind: 'UNKNOWN', code: string }
  | { kind: 'UNAVAILABLE', code: string }

/** Evidencia mínima para acreditar: importe exacto e identificador financiero propio del pago. */
export function evidenceProblem (status: Extract<ProviderStatus, { kind: 'PAID' }>, expectedMinor: bigint): string | null {
  if (!status.externalId) return 'EXTERNAL_ID_MISSING'

  return status.amountMinor === expectedMinor ? null : 'AMOUNT_MISMATCH'
}

/** Incidencias que acompañan a otra o avisan de una respuesta: cerrarlas no decide sobre el dinero. */
export const SECONDARY_INCIDENTS: readonly string[] = ['UNKNOWN_RESPONSE', 'ENVIRONMENT_MISMATCH', 'OVERPAYMENT', 'PARTIAL_REJECTED', 'PARTIAL_STALE']
/** Prueban que el proveedor reportó el pago, aunque no haya recibo. */
export const PAID_INCIDENTS: readonly string[] = ['EXTERNAL_ID_REUSED', 'EXTERNAL_ID_MISSING', 'AMOUNT_MISMATCH', 'LATE_PAYMENT', 'PAID_WHILE_REVERSING']
/** Del cobro completo, sin intento propio. */
export const CHECKOUT_INCIDENTS: readonly string[] = ['PARTIAL_FUNDS', 'SALE_ALREADY_PAID']

/** Solo letras y números en mayúsculas: la misma referencia escrita con espacios, guiones o minúsculas no acredita dos veces. */
export const normalizeReference = (value: string): string => value.normalize('NFKC').replace(/[\s#./_-]/g, '').toUpperCase()
/** Como se escribió y como se guarda la de un cobro manual. */
export const spellings = (reference?: string | null): string[] => reference?.trim() ? [...new Set([reference.trim(), normalizeReference(reference)])] : []
export const REFERENCE_FORMAT = /^[A-Z0-9]{4,40}$/

export const outstanding = (totalMinor: bigint, receipts: ReadonlyArray<{ status: ReceiptStatus, amountMinor: bigint }>): bigint =>
  receipts.reduce((left, receipt) => receipt.status === 'HELD' || receipt.status === 'APPLIED' ? left - receipt.amountMinor : left, totalMinor)
