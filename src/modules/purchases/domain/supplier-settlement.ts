import { formatPesos } from '@modules/payments/domain/services/sale-cash-rounding'
import { cashRounding } from 'exact-cart-totals'

import { purchaseFail, sumMinor } from './purchase-order'

/**
 * Motor de liquidación de pagos a proveedor. Única regla para separar, en centavos:
 * deuda, dinero entregado (efectivo y transferencia), aplicado a facturas, pendiente y excedente.
 *
 * Invariantes: entregado = efectivo + transferencia = aplicado + excedente; deuda = aplicado + pendiente.
 * Un excedente nunca se convierte solo en anticipo ni en ingreso: `assertSurplusResolved` exige que quien paga lo
 * reconozca por el valor exacto y con motivo.
 */
const ZERO = BigInt(0)

export interface PaymentSplit { deliveredMinor: bigint, appliedMinor: bigint, pendingMinor: bigint, advanceMinor: bigint }

/** Lo entregado cubre primero la deuda; lo que falta queda pendiente y lo que sobra es excedente por resolver. */
export function splitAgainstDebt (deliveredMinor: bigint, debtMinor: bigint): PaymentSplit {
  const appliedMinor = deliveredMinor < debtMinor ? deliveredMinor : debtMinor

  return { deliveredMinor, appliedMinor, pendingMinor: debtMinor - appliedMinor, advanceMinor: deliveredMinor - appliedMinor }
}

export type SettlementOptionKind = 'EXACT' | 'TRANSFER' | 'MIXED' | 'ROUND_DOWN' | 'ROUND_UP' | 'ADJUSTMENT'

export interface SettlementOption extends PaymentSplit {
  kind: SettlementOptionKind
  cashMinor: bigint
  bankMinor: bigint
  available: boolean
  /** Por qué no se puede elegir; null si está disponible. */
  blockedReason: string | null
}

export interface SettlementFacts {
  /** Saldo de las facturas abiertas del proveedor. */
  debtMinor: bigint
  /** Lo que se quiere pagar. */
  amountMinor: bigint
  /** Múltiplo mínimo que acepta la caja (política de la sesión). */
  unitMinor: bigint
  /** Efectivo esperado en la caja. */
  cashAvailableMinor: bigint
  /** Un proveedor archivado no recibe anticipos nuevos. */
  supplierActive: boolean
}

export interface SettlementQuote {
  representable: boolean
  /** Parte del valor que no se puede entregar en efectivo. */
  differenceMinor: bigint
  options: SettlementOption[]
}

/**
 * No hay política contable aprobada para absorber diferencias con proveedores (cuenta, tope y responsable): la opción se
 * informa y se bloquea. Una rebaja que el proveedor sí documenta entra por la nota crédito.
 */
export const ADJUSTMENT_BLOCKED = 'Falta que el contador apruebe la política de ajustes con proveedores. Si el proveedor te perdona la diferencia, registra su nota crédito.'

/** Opciones válidas para pagar `amountMinor` en efectivo. Con un valor representable solo existe el pago exacto. */
export function quoteSettlement (facts: SettlementFacts): SettlementQuote {
  const { debtMinor, amountMinor, unitMinor, cashAvailableMinor, supplierActive } = facts

  if (amountMinor <= ZERO) return purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', 'El valor debe ser positivo')
  const cash = cashRounding(amountMinor, unitMinor)
  const option = (kind: SettlementOptionKind, cashMinor: bigint, bankMinor: bigint, rules: Array<[boolean, string]>): SettlementOption => {
    const blockedReason = [[cashMinor > cashAvailableMinor, 'La caja no tiene suficiente efectivo'] as [boolean, string], ...rules].find(([blocked]) => blocked)?.[1] ?? null

    return { kind, cashMinor, bankMinor, ...splitAgainstDebt(cashMinor + bankMinor, debtMinor), available: blockedReason === null, blockedReason }
  }
  const noAdvance = (delivered: bigint): [boolean, string] => [!supplierActive && delivered > debtMinor, 'El proveedor está archivado: no recibe anticipos']

  if (cash.representable) return { representable: true, differenceMinor: ZERO, options: [option('EXACT', amountMinor, ZERO, [noAdvance(amountMinor)])] }
  const { lowerMinor, upperMinor } = cash
  const differenceMinor = amountMinor - lowerMinor
  const belowMinimum: [boolean, string] = [lowerMinor === ZERO, `El valor es menor que el mínimo en efectivo (${formatPesos(unitMinor)})`]

  return {
    representable: false,
    differenceMinor,
    options: [
      option('MIXED', lowerMinor, differenceMinor, [belowMinimum, [amountMinor > debtMinor, 'El pago mixto solo cubre facturas: el valor supera la deuda']]),
      option('TRANSFER', ZERO, amountMinor, [noAdvance(amountMinor)]),
      option('ROUND_DOWN', lowerMinor, ZERO, [belowMinimum, noAdvance(lowerMinor)]),
      option('ROUND_UP', upperMinor, ZERO, [noAdvance(upperMinor)]),
      { ...option('ADJUSTMENT', lowerMinor, ZERO, []), available: false, blockedReason: ADJUSTMENT_BLOCKED }
    ]
  }
}

/** Reconocimiento del excedente: valor exacto y motivo. */
export interface AdvanceAcknowledgement { amountMinor: bigint, reason: string }

/** Todo excedente exige reconocimiento por su valor exacto; sin excedente no se acepta ninguno (el cliente calculó otra cosa). */
export function assertSurplusResolved (deliveredMinor: bigint, appliedMinor: bigint, advance: AdvanceAcknowledgement | null): void {
  const surplus = deliveredMinor - appliedMinor

  if (surplus < ZERO) purchaseFail('PURCHASE_PAYMENT_OVERAPPLIED', 'Lo aplicado supera el valor del pago')
  if (surplus > ZERO && !advance) {
    purchaseFail('PURCHASE_PAYMENT_SURPLUS_UNRESOLVED', `Sobran ${formatPesos(surplus)} sin factura. Asígnalos a una factura o confirma que son un anticipo del proveedor.`)
  }
  if (advance && advance.amountMinor !== surplus) {
    purchaseFail('PURCHASE_ADVANCE_MISMATCH', `El anticipo confirmado (${formatPesos(advance.amountMinor)}) no coincide con lo que sobra (${formatPesos(surplus)}). Revisa el pago.`)
  }
}

export type SettlementResolution = 'EXACT' | 'PARTIAL' | 'MIXED' | 'ADVANCE'

/** Cómo quedó el pago, según las cifras y no según lo que diga el cliente. */
export function resolutionOf (split: PaymentSplit, mixed: boolean): SettlementResolution {
  if (split.advanceMinor > ZERO) return 'ADVANCE'
  if (mixed) return 'MIXED'

  return split.pendingMinor > ZERO ? 'PARTIAL' : 'EXACT'
}

export interface InvoiceShare { invoiceId: string, amountMinor: bigint }

/** Pago mixto: el efectivo cubre las facturas en el orden recibido y la transferencia lo que falte. Σ por factura se conserva. */
export function shareAcrossLegs (items: readonly InvoiceShare[], cashMinor: bigint): { cash: InvoiceShare[], bank: InvoiceShare[] } {
  const cash: InvoiceShare[] = []
  const bank: InvoiceShare[] = []
  let left = cashMinor

  for (const item of items) {
    const take = item.amountMinor < left ? item.amountMinor : left

    if (take > ZERO) cash.push({ invoiceId: item.invoiceId, amountMinor: take })
    if (item.amountMinor > take) bank.push({ invoiceId: item.invoiceId, amountMinor: item.amountMinor - take })
    left -= take
  }

  return { cash, bank }
}

/** Reparto del pago mixto: cada medio aporta y juntos suman exactamente lo aplicado (no genera anticipo). */
export function assertMixedLegs (amountMinor: bigint, cashMinor: bigint, items: readonly InvoiceShare[]): void {
  if (cashMinor <= ZERO || cashMinor >= amountMinor) purchaseFail('PURCHASE_MIXED_SPLIT_INVALID', 'En un pago mixto el efectivo debe ser mayor que cero y menor que el total')
  if (sumMinor(items.map(item => item.amountMinor)) !== amountMinor) purchaseFail('PURCHASE_MIXED_ONLY_INVOICES', 'El pago mixto debe quedar aplicado por completo a facturas')
}
