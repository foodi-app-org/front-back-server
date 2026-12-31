import type { Concept } from './chart'

/** What produced an entry. (sourceType, sourceId) is unique per store: it is the idempotency key. */
export const SOURCE_TYPES = [
  'SALE_PAYMENT',
  'REFUND_PAYMENT',
  'CASH_MOVEMENT',
  'CASH_OPENING',
  'CASH_CLOSING_VARIANCE',
  'REVERSAL',
  // R7.10: asiento de ajuste manual (reclasificación); nunca edita el asiento original.
  'ADJUSTMENT',
  // Cambio del medio de pago de una venta ya cobrada: mueve el valor entre cuentas de recaudo.
  'SALE_CORRECTION',
  'PURCHASE_RECEIPT',
  'SUPPLIER_INVOICE',
  'SUPPLIER_CREDIT_NOTE',
  'PURCHASE_RETURN',
  'SUPPLIER_PAYMENT',
  'ADVANCE_APPLICATION',
  'SALE_COST',
  'REFUND_COST',
  'INVENTORY_VALUATION',
  'EXPENSE_DOCUMENT',
  'EXPENSE_PAYMENT',
  // Dinero de un cobro electrónico recibido antes de registrar la venta (solo si el comercio lo activa).
  'WALLET_RECEIPT'
] as const
export type SourceType = typeof SOURCE_TYPES[number]

/** Analytical references carried by a line. They never change the accounting. */
export interface LineDimensions {
  sessionId?: string | null
  registerId?: string | null
  paymentId?: string | null
  movementId?: string | null
  saleId?: string | null
  thirdPartyId?: string | null
}

export interface DraftLine extends LineDimensions {
  concept: Concept
  debitMinor: bigint
  creditMinor: bigint
  memo?: string | null
}

export interface EntryDraft {
  sourceType: SourceType
  sourceId: string
  /** YYYY-MM-DD in the store's business timezone. */
  accountingDate: string
  description: string
  createdBy: string
  lines: DraftLine[]
}

export class AccountingError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'AccountingError'
  }
}

const fail = (code: string, message: string): never => { throw new AccountingError(code, message) }

/**
 * Drops zero lines and enforces the double-entry invariants:
 * every line is one-sided and non-negative, at least two lines remain,
 * and total debits equal total credits. Nothing unbalanced is ever persisted.
 */
export function normalizeDraft (draft: EntryDraft): EntryDraft {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.accountingDate)) fail('ACCOUNTING_INVALID_DATE', 'Fecha contable inválida')
  if (!draft.sourceId || draft.sourceId.length > 120) fail('ACCOUNTING_INVALID_SOURCE', 'Referencia de origen inválida')
  const lines = draft.lines.filter(line => line.debitMinor !== 0n || line.creditMinor !== 0n)
  let debit = 0n
  let credit = 0n

  for (const line of lines) {
    if (line.thirdPartyId != null && (line.thirdPartyId.length > 36 || !line.thirdPartyId.trim() || line.thirdPartyId !== line.thirdPartyId.trim())) {
      fail('ACCOUNTING_INVALID_THIRD_PARTY', 'Referencia de tercero inválida')
    }
    if (line.debitMinor < 0n || line.creditMinor < 0n) fail('ACCOUNTING_NEGATIVE_AMOUNT', 'Un asiento no admite importes negativos')
    if (line.debitMinor > 0n && line.creditMinor > 0n) fail('ACCOUNTING_TWO_SIDED_LINE', 'Cada línea va al débito o al crédito, no a ambos')
    debit += line.debitMinor
    credit += line.creditMinor
  }
  if (lines.length < 2) fail('ACCOUNTING_TOO_FEW_LINES', 'Un asiento necesita al menos dos líneas')
  if (debit !== credit) fail('ACCOUNTING_UNBALANCED', `Asiento descuadrado: débitos ${debit} ≠ créditos ${credit}`)

  return { ...draft, lines }
}

/** A line moving `amount` to the debit side (amount < 0 moves it to the credit side). */
export const debit = (concept: Concept, amount: bigint, extra: Omit<DraftLine, 'concept' | 'debitMinor' | 'creditMinor'> = {}): DraftLine =>
  amount >= 0n
    ? { concept, debitMinor: amount, creditMinor: 0n, ...extra }
    : { concept, debitMinor: 0n, creditMinor: -amount, ...extra }

/** A line moving `amount` to the credit side (amount < 0 moves it to the debit side). */
export const credit = (concept: Concept, amount: bigint, extra: Omit<DraftLine, 'concept' | 'debitMinor' | 'creditMinor'> = {}): DraftLine =>
  amount >= 0n
    ? { concept, debitMinor: 0n, creditMinor: amount, ...extra }
    : { concept, debitMinor: -amount, creditMinor: 0n, ...extra }

/** Business date of an instant in the store timezone. */
export function businessDate (at: string | Date, timeZone = 'America/Bogota'): string {
  const date = typeof at === 'string' ? new Date(at) : at

  if (Number.isNaN(date.getTime())) fail('ACCOUNTING_INVALID_DATE', 'Fecha contable inválida')
  // ICU versions can display the same locale with different field order and separators.
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const year = parts.find(part => part.type === 'year')!.value.padStart(4, '0')
  const month = parts.find(part => part.type === 'month')!.value
  const day = parts.find(part => part.type === 'day')!.value

  return `${year}-${month}-${day}`
}
