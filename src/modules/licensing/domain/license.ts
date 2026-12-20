import type { LicenseDecision } from './permit'

/** Local switch (env POS_LICENSING_MODE). OFF: never blocks; OBSERVE: reports only; ENFORCE: blocks new sales. */
export type LicensingMode = 'OFF' | 'OBSERVE' | 'ENFORCE'

export const parseLicensingMode = (value: string | undefined): LicensingMode =>
  value === 'ENFORCE' || value === 'OBSERVE' ? value : 'OFF'

export class LicensingError extends Error {
  constructor (readonly code: 'LICENSE_REQUIRED' | 'BILLING_UNAVAILABLE' | 'INVALID_STATE' | 'FORBIDDEN' | 'CONFLICT' | 'NOT_FOUND' | 'RATE_LIMITED', message: string) {
    super(message)
  }
}

/** Customer-facing message for each blocked state (debt is never confused with connectivity). */
export const BLOCK_MESSAGES: Record<string, string> = {
  BLOCKED_NO_LICENSE: 'Activa tu prueba gratis o elige un plan en Configuración inicial para seguir vendiendo.',
  BLOCKED_TRIAL_EXPIRED: 'Tu prueba gratis terminó. Elige un plan para seguir vendiendo.',
  BLOCKED_UNPAID: 'Tu plan venció. Renueva el pago para seguir vendiendo.',
  BLOCKED_PAYMENT_REVERSED: 'El último pago fue reversado. Paga de nuevo para seguir vendiendo.',
  BLOCKED_CANCELED: 'La suscripción fue cancelada. Elige un plan para seguir vendiendo.',
  BLOCKED_ADMIN: 'La suscripción está en revisión. Escríbenos para reactivarla.',
  LICENSE_UNVERIFIED: 'No pudimos verificar tu suscripción. Conecta este equipo a internet unos minutos.'
}

/**
 * Subscription verdicts of one request, evaluated once (no I/O afterwards: safe inside a transaction).
 * `newSale`: message when a NEW sale is blocked, else null. `openOrder`: message when finishing or adding to an
 * order opened at `openedAt` is blocked, else null (POS-CONTRACT §4: opened before the cutoff, within the grace).
 */
export interface SaleGate {
  newSale: string | null
  openOrder: (openedAt: Date) => string | null
}

export const OPEN_GATE: SaleGate = { newSale: null, openOrder: () => null }

/**
 * Whether a new sale may start. Closing open orders, cash counts and reads never go through this.
 * The local mode caps billing's mode: billing can relax enforcement (OBSERVE) but never turn on a mode the POS has OFF.
 */
export const saleVerdict = (mode: LicensingMode, decision: LicenseDecision): { allowed: boolean, wouldBlock: boolean, message: string | null } => {
  const blocked = !decision.commercialAllowed
  const message = blocked ? BLOCK_MESSAGES[decision.state] ?? BLOCK_MESSAGES.BLOCKED_UNPAID : null
  if (mode === 'OFF') return { allowed: true, wouldBlock: false, message: null }
  if (!blocked) return { allowed: true, wouldBlock: false, message: null }
  if (mode === 'OBSERVE' || !decision.enforced) return { allowed: true, wouldBlock: true, message }
  return { allowed: false, wouldBlock: true, message }
}
