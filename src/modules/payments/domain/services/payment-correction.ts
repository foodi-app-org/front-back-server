/**
 * Marca de un cobro que intervino en una corrección del medio de pago (`policySnapshot.correction`). La llevan el cobro
 * anterior, que queda CANCELLED, y el que lo reemplaza. Quien verifica la caja la usa para saber qué movimiento esperar.
 */
export const PAYMENT_CORRECTION_MODES = ['CASH_MOVED', 'COUNT_VARIANCE', 'NON_CASH'] as const
/**
 * CASH_MOVED: el turno seguía abierto y su efectivo esperado se ajustó. COUNT_VARIANCE: el turno ya había cerrado y el
 * valor se explicó con su faltante o sobrante, sin mover ninguna caja. NON_CASH: ninguno de los dos medios es efectivo.
 */
export type PaymentCorrectionMode = typeof PAYMENT_CORRECTION_MODES[number]
export interface PaymentCorrectionMark { id: string, mode: PaymentCorrectionMode }

export function correctionOf (payment: { policySnapshot?: unknown }): PaymentCorrectionMark | null {
  try {
    const raw = payment.policySnapshot
    const mark = ((typeof raw === 'string' ? JSON.parse(raw) : raw) as { correction?: PaymentCorrectionMark } | null)?.correction

    return mark && typeof mark.id === 'string' && PAYMENT_CORRECTION_MODES.includes(mark.mode) ? mark : null
  } catch { return null }
}

/** La misma política con la marca de la corrección. */
export function withCorrection (policySnapshot: string, mark: PaymentCorrectionMark): string {
  return JSON.stringify({ ...(JSON.parse(policySnapshot) as Record<string, unknown>), correction: mark })
}
