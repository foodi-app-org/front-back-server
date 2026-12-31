import type { PaymentKind } from '@modules/payments/domain/entities/sale-payment.entity'
import { MAX_SALE_LINES } from '@modules/status_order/domain/sale-limits'

/** Días que una venta admite correcciones desde que se cobró. */
export const CORRECTION_MAX_AGE_DAYS = 30
/** Tope por venta, contando todas sus versiones. */
export const CORRECTION_MAX_PER_SALE = 20
/** Tamaño máximo de un borrador: la vista previa lo ensaya con el candado de escritura tomado. */
export const MAX_ADDED_LINES = 200
export const MAX_LINE_EXTRAS = 50
/** Vigencia de la autorización del propietario. */
export const APPROVAL_TTL_MS = 15 * 60_000

export const CORRECTION_REASONS = {
  WRONG_METHOD: 'Medio de pago equivocado',
  WRONG_PRODUCT: 'Producto o cantidad equivocada',
  MISSING_DISCOUNT: 'Descuento mal aplicado',
  CUSTOMER_REQUEST: 'El cliente lo pidió',
  OTHER: 'Otro'
} as const
export type CorrectionReason = keyof typeof CORRECTION_REASONS

export type CorrectionKind = 'PAYMENT' | 'CONTENT'
export type CorrectionStatus = 'REQUESTED' | 'APPROVED' | 'APPLIED' | 'REJECTED'
export type Disposition = 'RESTOCK' | 'DAMAGED' | 'NO_STOCK'
export type Rounding = 'DOWN' | 'UP'

export interface ExtraDraft { extraId: string, quantity: number }
/** Línea de la venta que se conserva, igual o con menos unidades. La que no aparece se quita completa. */
export interface KeptLineDraft { lineId: string, quantity: number, free: boolean, extras: ExtraDraft[], /** Qué pasó con las unidades y los complementos quitados. */ removed: Disposition }
export interface AddedLineDraft { productId: string, quantity: number, free: boolean, extras: ExtraDraft[] }
export interface RemovedLineDraft { lineId: string, removed: Disposition }

/** `externalReference`: comprobante del medio sin efectivo (el pago que sí entró, o la diferencia que se devolvió). */
export interface PaymentDraft { kind: 'PAYMENT', methodId: string, rounding: Rounding | null, externalReference: string | null }
export interface ContentDraft {
  kind: 'CONTENT'
  kept: KeptLineDraft[]
  removed: RemovedLineDraft[]
  added: AddedLineDraft[]
  discount: { type: 'PERCENT' | 'AMOUNT', value: number } | null
  rounding: Rounding | null
  externalReference: string | null
}
export type CorrectionDraft = PaymentDraft | ContentDraft

export class CorrectionError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'CorrectionError'
  }
}
export function ensure (condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new CorrectionError(code, message)
}

/** `productId` y `extraId`: el producto o complemento del que habla el aviso, para poder abrirlo. */
export interface Notice { code: string, message: string, productId?: string, extraId?: string }

/** Lo que verá quien autoriza y lo que quedará guardado como evidencia. Importes en centavos, como texto. */
export interface CorrectionQuote {
  kind: CorrectionKind
  saleId: string
  saleReference: string
  soldAt: string
  /** Turno en el que se cobró y dónde se hará la corrección. */
  originalSession: { id: string, registerName: string, status: string }
  /** Caja de quien corrige: de ella sale o a ella entra la diferencia. */
  drawerName: string
  /** Qué cambia, línea por línea, con el destino de lo que se quita. Es lo que lee quien autoriza. */
  changes: string[]
  /** ORIGINAL_OPEN: en la misma caja. COUNT: contra el arqueo ya cerrado, sin mover cajas. CURRENT: en la caja abierta de quien corrige. NON_CASH: ninguna caja. */
  settlement: 'ORIGINAL_OPEN' | 'COUNT' | 'CURRENT' | 'NON_CASH'
  before: SideView
  after: SideView
  differenceMinor: string
  /** Efecto en la caja: positivo entra efectivo, negativo sale. */
  cashDeltaMinor: string
  /** Lo que hay que devolverle (negativo) o cobrarle (positivo) al cliente, por el medio de la venta. */
  customerDeltaMinor: string
  /** `unit`: identidad de lo que se mueve, para comparar al aplicar aunque lo renombren. Falta en solicitudes guardadas antes. */
  inventory: Array<{ name: string, delta: number, unit?: string }>
  /** Efecto en la ganancia del día de la corrección; null si no se puede saber. */
  profitDeltaMinor: string | null
  fiscal: Notice | null
  /** Valores posibles cuando el efectivo no se puede pagar exacto. */
  roundingOptions: { lowerMinor: string, upperMinor: string } | null
  warnings: Notice[]
  blockers: Notice[]
}
export interface SideView {
  methodName: string
  paymentKind: PaymentKind
  netMinor: string
  taxMinor: string
  discountMinor: string
  /** Dinero recibido o entregado de verdad (con redondeo). */
  settledMinor: string
  lines: Array<{ name: string, quantity: number, free: boolean, extras: string[], amountMinor: string }>
}

export interface SaleCorrection {
  id: string
  idStore: string
  saleId: string
  saleReference: string
  kind: CorrectionKind
  status: CorrectionStatus
  draft: CorrectionDraft
  quote: CorrectionQuote
  quoteHash: string
  reasonCode: CorrectionReason
  reason: string
  requestedBy: string
  requestedAt: string
  sessionId: string
  approvedBy: string | null
  approvedAt: string | null
  approvalExpiresAt: string | null
  rejectedBy: string | null
  rejectedAt: string | null
  rejectReason: string | null
  appliedBy: string | null
  appliedAt: string | null
  originalSessionId: string | null
  originalPaymentId: string | null
  newPaymentId: string | null
  refundId: string | null
  resultSaleId: string | null
  resultReference: string | null
  /** Quien cobró la venta la primera vez: la versión nueva le sigue contando como suya. */
  soldBy: string | null
  cashDeltaMinor: string | null
  countExplainedMinor: string | null
  idempotencyKey: string
}

export const REQUEST_TTL_MS = 86_400_000
/** Una solicitud sin resolver caduca: ya nadie la puede autorizar y otra persona puede pedir una nueva. */
export const requestExpired = (correction: SaleCorrection, at: Date): boolean =>
  (correction.status === 'REQUESTED' || correction.status === 'APPROVED') && at.getTime() - Date.parse(correction.requestedAt) > REQUEST_TTL_MS

/** «T-123» → «T-123-V2» → «T-123-V3». */
export function nextReference (reference: string): string {
  const match = /^(.*)-V(\d+)$/.exec(reference)

  return match ? `${match[1]}-V${Number(match[2]) + 1}` : `${reference}-V2`
}

const text = (value: unknown, label: string, max = 100): string => {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, 'CORRECTION_INVALID_INPUT', `${label} requerido o demasiado largo`)

  return value.trim()
}
const units = (value: unknown, label: string): number => {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1_000_000, 'CORRECTION_INVALID_INPUT', `${label}: usa un número entero mayor que cero`)

  return value
}
const DISPOSITIONS: readonly Disposition[] = ['RESTOCK', 'DAMAGED', 'NO_STOCK']
const disposition = (value: unknown): Disposition => {
  ensure(DISPOSITIONS.includes(value as Disposition), 'CORRECTION_INVALID_INPUT', 'Indica si lo quitado vuelve al inventario')

  return value as Disposition
}
const rounding = (value: unknown): Rounding | null => {
  if (value == null) return null
  ensure(value === 'DOWN' || value === 'UP', 'CORRECTION_INVALID_INPUT', 'Sentido del redondeo inválido')

  return value
}
const extras = (value: unknown): ExtraDraft[] => {
  const list = (Array.isArray(value) ? value : []).map(raw => ({
    extraId: text((raw as ExtraDraft).extraId, 'Complemento'), quantity: units((raw as ExtraDraft).quantity, 'Cantidad del complemento')
  }))

  ensure(list.length <= MAX_LINE_EXTRAS, 'CORRECTION_INVALID_INPUT', `Máximo ${MAX_LINE_EXTRAS} complementos por línea`)
  ensure(new Set(list.map(extra => extra.extraId)).size === list.length, 'CORRECTION_INVALID_INPUT', 'No repitas un complemento en la misma línea')

  return list.sort((a, b) => a.extraId.localeCompare(b.extraId))
}
const externalReference = (value: unknown): string | null => {
  if (value == null || String(value).trim() === '') return null
  const proof = text(value, 'Referencia del pago', 60)

  // La lee quien autoriza: sin signos con los que se pueda redactar una frase que parezca del sistema.
  ensure(/^[\p{L}\p{N} ._\-/#]+$/u.test(proof), 'CORRECTION_INVALID_INPUT', 'La referencia del pago solo admite letras, números y . _ - / #')

  return proof
}

/** Borrador con solo los campos conocidos, validado y en orden estable: dos borradores iguales dan la misma huella. */
export function normalizeDraft (raw: unknown): CorrectionDraft {
  const draft = (raw ?? {}) as { kind?: string, methodId?: unknown, rounding?: unknown, externalReference?: unknown } & Partial<Omit<ContentDraft, 'kind' | 'rounding' | 'externalReference'>>

  if (draft.kind === 'PAYMENT') return { kind: 'PAYMENT', methodId: text(draft.methodId, 'Medio de pago'), rounding: rounding(draft.rounding), externalReference: externalReference(draft.externalReference) }
  ensure(draft.kind === 'CONTENT', 'CORRECTION_INVALID_INPUT', 'Tipo de corrección inválido')
  ensure((draft.added ?? []).length <= MAX_ADDED_LINES && (draft.kept ?? []).length + (draft.removed ?? []).length <= MAX_SALE_LINES, 'CORRECTION_INVALID_INPUT', `Demasiadas líneas: agrega como máximo ${MAX_ADDED_LINES} por corrección`)
  const kept = (draft.kept ?? []).map(line => ({
    lineId: text(line.lineId, 'Línea'), quantity: units(line.quantity, 'Cantidad'), free: line.free === true, extras: extras(line.extras), removed: disposition(line.removed ?? 'RESTOCK')
  })).sort((a, b) => a.lineId.localeCompare(b.lineId))
  const removed = (draft.removed ?? []).map(line => ({ lineId: text(line.lineId, 'Línea'), removed: disposition(line.removed) })).sort((a, b) => a.lineId.localeCompare(b.lineId))
  const added = (draft.added ?? []).map(line => ({ productId: text(line.productId, 'Producto'), quantity: units(line.quantity, 'Cantidad'), free: line.free === true, extras: extras(line.extras) }))
  const ids = [...kept, ...removed].map(line => line.lineId)

  ensure(new Set(ids).size === ids.length, 'CORRECTION_INVALID_INPUT', 'Hay una línea repetida')
  ensure(kept.length + added.length > 0, 'CORRECTION_EMPTY', 'La venta quedaría sin productos. Para anularla usa «Cancelar venta»')
  const value = draft.discount?.value ?? 0

  ensure(Number.isSafeInteger(value) && value >= 0, 'CORRECTION_INVALID_INPUT', 'El descuento debe ser un número entero')
  ensure(!draft.discount || draft.discount.type === 'AMOUNT' || (draft.discount.type === 'PERCENT' && value <= 100), 'CORRECTION_INVALID_INPUT', 'El descuento debe estar entre 0 % y 100 %')

  return { kind: 'CONTENT', kept, removed, added, discount: draft.discount && value > 0 ? { type: draft.discount.type, value } : null, rounding: rounding(draft.rounding), externalReference: externalReference(draft.externalReference) }
}

export interface CountMath { varianceMinor: bigint, /** Lo ya explicado por otras correcciones de ese turno, con signo. */ explainedMinor: bigint }
/**
 * Efectivo que un turno cerrado aún puede explicar. Marcar como transferencia un cobro registrado en efectivo exige que
 * el arqueo mostrara ese faltante; al revés, un sobrante. Sin esa diferencia, el conteo contradice la corrección. Lo ya
 * explicado se puede deshacer: el total explicado siempre queda entre cero y la diferencia del conteo.
 * @param cashDeltaMinor - Cambio del efectivo que debió haber en ese turno (negativo: había menos).
 */
export function countExplains ({ varianceMinor, explainedMinor }: CountMath, cashDeltaMinor: bigint): boolean {
  const next = explainedMinor + cashDeltaMinor

  return varianceMinor < 0n ? next >= varianceMinor && next <= 0n : next >= 0n && next <= varianceMinor
}

export type DrawerVerdict = { ok: true, belowMinimum: boolean } | { ok: false, shortfallMinor: bigint }
/** ¿La caja puede con el movimiento neto? Nunca queda por debajo de cero; por debajo de su base mínima solo se avisa. */
export function drawerCovers (expectedMinor: bigint, deltaMinor: bigint, minimumFloatMinor: bigint): DrawerVerdict {
  const after = expectedMinor + deltaMinor

  return after < 0n ? { ok: false, shortfallMinor: -after } : { ok: true, belowMinimum: deltaMinor < 0n && after < minimumFloatMinor }
}
