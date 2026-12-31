import { nextRefundKind } from '@modules/sales_refunds/domain/refund-legs'

import type {
  CancellationAccount,
  CancellationBlocker,
  CancellationCashProof, CancellationRefund,
CancellationSettlementVerification,
  SaleCancellationCharges,
  SaleCancellationSnapshot,
  SaleCancellationView
} from './cancellation.types'

export class CancellationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'CancellationError'
  }
}
export function assertCancellation(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new CancellationError(code, message)
}
const LIMIT = 9007199254740991n

export function minorUnits(raw: unknown, label: string): bigint {
  assertCancellation(typeof raw === 'string' && /^(0|[1-9]\d*)$/.test(raw),
    'CANCELLATION_INVALID_AMOUNT', `Valor monetario inválido: ${label}`)
  const amount = BigInt(raw)

  assertCancellation(amount <= LIMIT, 'CANCELLATION_AMOUNT_OVERFLOW', 'Valor fuera del rango contable')

  return amount
}
export function mandatoryText(raw: unknown, label: string, max: number): string {
  assertCancellation(typeof raw === 'string' && raw.trim().length > 0 && raw.trim().length <= max,
    'CANCELLATION_INVALID_INPUT', `${label} obligatorio (máximo ${max} caracteres)`)

  return raw.trim()
}
/** Texto opcional: vacío o ausente → null; si viene, se valida como mandatoryText. */
export function optionalText(raw: unknown, label: string, max: number): string | null {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) return null

  return mandatoryText(raw, label, max)
}
/** Checks immutable original payment before allowing the existing refund engine to act. */
export function validateCancelablePayment(snapshot: SaleCancellationSnapshot, refunds: readonly CancellationRefund[] = []): {
  paymentKind: string
  collectedMinor: string
  excludedChargesMinor: string
} {
  assertCancellation(snapshot.historicalState === 4, 'CANCELLATION_NOT_CONCLUDED',
    'Esta operación no es una venta cobrada/concluida. No se puede anular por reembolso')
  const paid = snapshot.payments.filter(x => x.direction === 'COLLECTION' && x.status === 'CONFIRMED')
  const pending = snapshot.payments.filter(x => x.direction === 'COLLECTION' && x.status === 'PENDING')

  assertCancellation(paid.length >= 1 && pending.length === 0, 'CANCELLATION_PAYMENT_UNSUPPORTED',
    'Se requiere el cobro original confirmado y ningún cobro pendiente')
  assertCancellation(snapshot.merchandiseNetMinor !== null, 'CANCELLATION_LEGACY_SALE',
    'Esta venta histórica no tiene netTotal verificable')
  const net = minorUnits(snapshot.merchandiseNetMinor, 'netTotal')
  const delivery = snapshot.deliveryMinor == null ? 0n : minorUnits(snapshot.deliveryMinor, 'valueDelivery')
  const tip = snapshot.tipMinor == null ? 0n : minorUnits(snapshot.tipMinor, 'tip')
  const applied = paid.map(payment => minorUnits(payment.amountAppliedMinor, 'amountAppliedMinor'))
  const received = paid.map(payment => minorUnits(payment.settlementAmountMinor, 'settlementAmountMinor'))
  const amount = applied.reduce((sum, value) => sum + value, 0n)
  const settled = received.reduce((sum, value) => sum + value, 0n)

  assertCancellation(paid.every(payment => payment.originalCashVerified === true), 'CANCELLATION_ORIGINAL_CASH_NOT_RECONCILED',
    'El cobro original no concilia con los movimientos físicos de caja')
  assertCancellation(paid.every(({ kind }) => ['CASH', 'CARD', 'BANK_TRANSFER', 'DIGITAL_WALLET', 'OTHER'].includes(kind)),
    'CANCELLATION_PAYMENT_UNSUPPORTED', 'Medio de pago sin clasificación financiera')
  // Refund v4 only reverses MERCHANDISE, never delivery, tip, external charges or rounding.
  // Propina y domicilio NO bloquean: se conservan (propina → 2380, de los trabajadores; domicilio → ingreso
  // propio o de terceros) y se informan como cargos excluidos. Nunca en silencio: `request` exige que el
  // operador confirme exactamente ese importe (assertRetainedChargesAcknowledged).
  // Sí bloquea una diferencia financiera: lo aplicado no se explica por mercancía + propina + domicilio, o lo
  // recibido difiere de lo aplicado sin un redondeo de efectivo (cuenta 5395, a la baja o al alza) que lo explique.
  // Cobro en efectivo redondeado: la devolución entrega el efectivo cobrado por la mercancía y revierte el
  // redondeo en 5395 (roundedCashRefund).
  const onlyCashRounded = paid.every((payment, index) => payment.kind === 'CASH' || applied[index] === received[index])

  assertCancellation(amount === net + tip + delivery && onlyCashRounded,
    'CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION',
    'El cobro no cuadra con mercancía, propina y domicilio. Debe conciliarse antes de una cancelación total')
  // Lo cobrado es lo que entró: con redondeo, el efectivo, no el total.
  // Venta mixta: solo hay que elegir caja si queda efectivo por entregar (vuelve antes que lo electrónico).
  const paymentKind = nextRefundKind(paid.map(({ kind }, index) => ({ paymentKind: kind, amountAppliedMinor: applied[index] })), refunds)

  return { paymentKind, collectedMinor: settled.toString(), excludedChargesMinor: (tip + delivery).toString() }
}

/**
 * Cargos que la cancelación conserva (propina/domicilio): el operador debe confirmar el importe exacto que
 * vio. Sin cargos no se exige nada (contrato previo intacto); un importe distinto rechaza sin mover dinero.
 */
export function assertRetainedChargesAcknowledged(excludedChargesMinor: string, acknowledged: string | null | undefined): void {
  if (excludedChargesMinor === '0') return
  assertCancellation(acknowledged === excludedChargesMinor, 'CANCELLATION_RETAINED_CHARGES_NOT_ACKNOWLEDGED',
    'Confirma que la propina y el domicilio de esta venta no se devuelven (importe vigente) antes de cancelar')
}

/** Valor monetario conocido o null (nunca lanza: describir no es validar). */
const knownMinor = (raw: unknown): bigint | null => {
  if (raw === null || raw === undefined) return null
  try { return minorUnits(typeof raw === 'string' ? raw : String(raw), 'valor') } catch { return null }
}
const out = (value: bigint | null): string | null => value === null ? null : value.toString()

/**
 * Desglose histórico del cobro. Se calcula aunque la venta no sea cancelable: la elegibilidad
 * no debe ocultar datos que existen. Sin efectos secundarios; no decide nada.
 */
export function describeSaleCharges(snapshot: SaleCancellationSnapshot): SaleCancellationCharges {
  const collections = snapshot.payments.filter(x => x.direction === 'COLLECTION')
  const confirmed = collections.filter(x => x.status === 'CONFIRMED')
  const pending = collections.filter(x => x.status === 'PENDING')
  const main = confirmed.find(({ kind }) => kind === 'CASH') ?? confirmed[0] ?? null
  const total = (values: Array<bigint | null>): bigint | null => values.length === 0 ? null : values.reduce((sum, value) => sum === null || value === null ? null : sum + value, 0n)
  const applied = total(confirmed.map(payment => knownMinor(payment.amountAppliedMinor)))
  const settled = total(confirmed.map(payment => knownMinor(payment.settlementAmountMinor)))
  const merchandise = knownMinor(snapshot.merchandiseNetMinor)
  // Domicilio/propina ausentes en la cabecera se registran como 0 (mismo criterio que validateCancelablePayment).
  const tip = snapshot.tipMinor == null ? 0n : knownMinor(snapshot.tipMinor)
  const delivery = snapshot.deliveryMinor == null ? 0n : knownMinor(snapshot.deliveryMinor)
  const unexplained = applied !== null && merchandise !== null && tip !== null && delivery !== null
    ? applied - merchandise - tip - delivery : null

  return {
    paymentKind: main?.kind ?? null,
    confirmedCollections: confirmed.length,
    pendingCollections: pending.length,
    appliedMinor: out(applied),
    settledMinor: out(settled),
    roundingMinor: applied !== null && settled !== null ? out(settled - applied) : null,
    merchandiseMinor: out(merchandise),
    tipMinor: out(tip),
    deliveryMinor: out(delivery),
    deliveryMode: snapshot.delivery?.mode ?? null,
    externalDeliveryMinor: snapshot.delivery ? snapshot.delivery.externalChargeMinor : null,
    thirdPartyDeliveryMinor: snapshot.delivery ? snapshot.delivery.thirdPartyPayableMinor : null,
    unexplainedMinor: out(unexplained)
  }
}

/**
 * Motivos concretos de CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION, con su importe: solo
 * diferencias financieras (propina y domicilio se conservan, no bloquean). Solo explica el rechazo.
 */
export function chargeBlockers(charges: SaleCancellationCharges): CancellationBlocker[] {
  const blockers: CancellationBlocker[] = []

  if (charges.unexplainedMinor !== null && charges.unexplainedMinor !== '0') {
    blockers.push({ code: 'CANCELLATION_UNEXPLAINED_CHARGE', amountMinor: charges.unexplainedMinor })
  }
  // Solo un redondeo de efectivo (a la baja o al alza) explica que lo recibido difiera de lo aplicado.
  const rounding = charges.roundingMinor === null ? null : BigInt(charges.roundingMinor)

  if (rounding !== null && rounding !== 0n && charges.paymentKind !== 'CASH') {
    blockers.push({ code: 'CANCELLATION_SETTLEMENT_MISMATCH', amountMinor: charges.roundingMinor })
  }

  return blockers
}

export function verifyCashRefundEvidence(
  refunds: readonly CancellationRefund[], proofs: readonly CancellationCashProof[]
): { valid: boolean; issues: string[] } {
  const issues: string[] = []
  const byRefund = new Map<string, CancellationCashProof[]>()

  for (const proof of proofs) {
    byRefund.set(proof.refundId, [...(byRefund.get(proof.refundId) ?? []), proof])
  }
  for (const refund of refunds.filter(r => r.status === 'COMPLETED')) {
    const all = byRefund.get(refund.id) ?? []
    // Un pago por tramo en una venta mixta; en las demás, uno solo.
    const parts = refund.legs?.length ? refund.legs : [{ paymentId: refund.paymentId, amountMinor: refund.amountMinor }]

    if (new Set(all.map(row => row.paymentId)).size !== parts.length || !parts.some(part => part.paymentId === refund.paymentId)) {
      issues.push(`CANCELLATION_PAYMENT_EVIDENCE:${refund.id}`)
      continue
    }
    for (const part of parts) {
    const rows = all.filter(row => row.paymentId === part.paymentId)
    const p = rows[0]

    if (!p || !p.paymentId ||
      p.paymentStatus !== 'CONFIRMED' || p.paymentDirection !== 'REFUND' ||
      p.paymentAmountMinor !== part.amountMinor) {
      issues.push(`CANCELLATION_PAYMENT_EVIDENCE:${refund.id}`)
      continue
    }
    const recorded = rows.filter(x => x.movementId !== null)

    if (p.paymentKind === 'CASH') {
      // Se compara contra el efectivo entregado; sin el dato (lecturas antiguas) es el importe.
      const delivered = p.paymentSettlementMinor ?? part.amountMinor
      const expectedCount = minorUnits(delivered, 'refund.settlementMinor') > 0n ? 1 : 0

      if (recorded.length !== expectedCount || recorded.some(x =>
        x.movementType !== 'REFUND_CASH' || x.movementDirection !== 'OUT' ||
        x.movementAmountMinor !== delivered
      )) issues.push(`CANCELLATION_CASH_MOVEMENT:${refund.id}`)
    } else if (recorded.length) {
      issues.push(`CANCELLATION_EXTERNAL_WITH_CASH_MOVEMENT:${refund.id}`)
    }
    }
  }

  return { valid: issues.length === 0, issues }
}

export function projectCancellation(input: {
  snapshot: SaleCancellationSnapshot
  refunds: readonly CancellationRefund[]
  accounting: CancellationAccount | null
  proofs: readonly CancellationCashProof[]
  settlements: readonly CancellationSettlementVerification[]
  /** IDs selected from trusted sale_cancellation_operations; NEVER client-controlled markers. */
  cancellationRefundIds?: readonly string[]
}): SaleCancellationView {
  const { snapshot, refunds, accounting, proofs, settlements } = input
  const issues: string[] = []
  const trustedIds = new Set(input.cancellationRefundIds ?? [])
  const applicable = refunds.filter(refund => trustedIds.has(refund.id)).sort((a,b) =>
    a.requestedAt.localeCompare(b.requestedAt) || a.id.localeCompare(b.id))
  const latestCancellationRefund = applicable.at(-1) ?? null
  const charges = describeSaleCharges(snapshot)
  let paymentKind: string | null = null
  let collectedMinor: string | null = null
  let excludedChargesMinor: string | null = null
  let eligible = true

  try {
    const payment = validateCancelablePayment(snapshot, refunds)

    paymentKind = payment.paymentKind
    collectedMinor = payment.collectedMinor
    excludedChargesMinor = payment.excludedChargesMinor
  } catch (error) {
    eligible = false
    issues.push(error instanceof CancellationError ? error.code : 'CANCELLATION_INVALID_SALE')
  }
  const cash = verifyCashRefundEvidence(refunds, proofs)

  issues.push(...cash.issues)
  const finished = refunds.filter(r => r.status === 'COMPLETED')
  const confirmedIds = new Set(finished.map(r => r.id))
  const auditedIds = new Set(settlements.map(r => r.refundId))
  const settlementOk = settlements.length === confirmedIds.size &&
    auditedIds.size === settlements.length &&
    settlements.every(r => confirmedIds.has(r.refundId) && r.accountingVerified)

  if (!settlementOk) issues.push('CANCELLATION_FULL_SETTLEMENT_AUDIT_FAILED')
  for (const record of settlements) issues.push(...record.issues.map(x => `${x}:${record.refundId}`))
  if (accounting) issues.push(...accounting.issues, ...accounting.stockIssues)
  let snapshotMatches = true

  if (accounting) {
    const confirmed = refunds.filter(r => r.status === 'COMPLETED').reduce((n, r) => n + minorUnits(r.amountMinor, 'refund'), 0n)
    const pending = refunds.filter(r => r.status === 'PENDING_EXTERNAL').reduce((n, r) => n + minorUnits(r.amountMinor, 'pending'), 0n)

    if (confirmed.toString() !== accounting.confirmedRefundMinor ||
      pending.toString() !== accounting.pendingRefundMinor) {
      issues.push('CANCELLATION_READ_SNAPSHOT_INCONSISTENT')
      snapshotMatches = false
    }
  }
  const auditOk = accounting !== null && accounting.verified && accounting.kardexVerified && cash.valid && settlementOk && snapshotMatches
  const stillPending = refunds.some(r => r.status === 'PENDING_EXTERNAL')
  const cancellationPending = applicable.some(r => r.status === 'PENDING_EXTERNAL')
  const allReturned = accounting !== null && accounting.lines.length > 0 &&
    accounting.lines.every(l => l.remainingQuantity === 0 && l.reservedQuantity === 0 &&
      l.returnedQuantity === l.soldQuantity)
  const moneyReturned = accounting !== null &&
    accounting.confirmedRefundMinor === accounting.originalMerchandiseMinor &&
    accounting.pendingRefundMinor === '0'
  let cancellationStatus: SaleCancellationView['cancellationStatus'] = 'ELIGIBLE'

  if (snapshot.historicalState !== 4) cancellationStatus = 'NOT_CONCLUDED'
  else if (!snapshot.merchandiseNetMinor || snapshot.payments.filter(x => x.direction === 'COLLECTION' && x.status === 'CONFIRMED').length === 0)
    cancellationStatus = 'UNSUPPORTED_PAYMENT'
  else if (!eligible) cancellationStatus = issues.includes('CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION')
    ? 'CHARGES_REQUIRE_MANUAL_RECONCILIATION' : 'RECONCILIATION_REQUIRED'
  else if (!auditOk) cancellationStatus = 'RECONCILIATION_REQUIRED'
  else if (cancellationPending) cancellationStatus = 'PENDING_EXTERNAL'
  else if (stillPending) cancellationStatus = 'PENDING_OTHER_REFUND'
  else if (allReturned && moneyReturned) cancellationStatus = applicable.some(r => r.status === 'COMPLETED') ? 'FINANCIALLY_CANCELLED' : 'ALREADY_REFUNDED'
  else if (latestCancellationRefund?.status === 'CANCELLED') cancellationStatus = 'PENDING_WITHDRAWN'

  return {
    saleId: snapshot.saleId, saleReference: snapshot.saleReference, historicalState: snapshot.historicalState,
    cancellationStatus, commercialStatus: accounting?.commercialStatus ?? 'NOT_REFUNDED',
    canRequest: eligible && auditOk && !stillPending && !allReturned,
    paymentKind,
    originalMerchandiseMinor: snapshot.merchandiseNetMinor,
    originalCollectedMinor: collectedMinor,
    excludedChargesMinor,
    confirmedRefundMinor: accounting?.confirmedRefundMinor ?? null,
    pendingRefundMinor: accounting?.pendingRefundMinor ?? null,
    effectiveMerchandiseMinor: accounting?.effectiveMerchandiseMinor ?? null,
    verified: auditOk && eligible,
    kardexVerified: accounting?.kardexVerified ?? false,
    cashVerified: cash.valid,
    // No provider API consulted. An operator's external confirmation does NOT prove provider settlement.
    providerVerified: paymentKind === 'CASH' ? null : false,
    issues: [...new Set(issues)],
    charges,
    blockers: cancellationStatus === 'CHARGES_REQUIRE_MANUAL_RECONCILIATION' ? chargeBlockers(charges) : [],
    latestCancellationRefund, lines: accounting?.lines ?? []
  }
}
