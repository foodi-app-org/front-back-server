import { minor } from 'exact-cart-totals'

import type { Concept } from '../../accounting/domain/chart'
import {
 credit, debit, type DraftLine, type EntryDraft
} from '../../accounting/domain/journal'
import {
 DOC_KINDS_SUPPORTING_DEDUCTION, SUPPLIER_DOC_KINDS, type SupplierDocKind
} from '../../purchases/domain/supplier-invoice'

/**
 * Gastos (plan de proveedores, fase 1). Un gasto es un documento con líneas por categoría; cada categoría apunta a un
 * CONCEPTO contable (el comercio decide su cuenta con el mapeo). Un gasto no es una compra de mercancía: no toca
 * inventario ni costo de ventas. Cuentas y tratamiento del IVA por defecto: [VALIDAR CONTADOR].
 */
export class ExpenseError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'ExpenseError'
  }
}
export const expenseFail = (code: string, message: string): never => { throw new ExpenseError(code, message) }

export interface ExpenseCategory { key: string, concept: Concept, label: string, description: string }

export const EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  { key: 'PAYROLL', concept: 'EXPENSE_PAYROLL', label: 'Personal', description: 'Sueldos, prestaciones y seguridad social.' },
  { key: 'FEES', concept: 'EXPENSE_FEES', label: 'Honorarios', description: 'Contador, abogado, asesores y otros servicios profesionales.' },
  { key: 'RENT', concept: 'EXPENSE_RENT', label: 'Arriendo', description: 'Arrendamiento del local, bodega o equipos.' },
  { key: 'UTILITIES', concept: 'EXPENSE_UTILITIES', label: 'Servicios públicos', description: 'Energía, agua, gas, internet y telefonía.' },
  { key: 'MAINTENANCE', concept: 'EXPENSE_MAINTENANCE', label: 'Mantenimiento', description: 'Reparaciones y mantenimiento de local y equipos.' },
  { key: 'MARKETING', concept: 'EXPENSE_MARKETING', label: 'Publicidad', description: 'Publicidad, redes sociales y promociones.' },
  { key: 'SUPPLIES', concept: 'EXPENSE_SUPPLIES', label: 'Aseo y cafetería', description: 'Elementos de aseo, cafetería y papelería.' },
  { key: 'TRANSPORT', concept: 'EXPENSE_TRANSPORT', label: 'Transporte', description: 'Fletes de operación, taxis y viáticos.' },
  { key: 'OTHER', concept: 'OPERATING_EXPENSES', label: 'Otros gastos', description: 'Todo gasto operativo que no encaja en las demás categorías.' }
]
const CATEGORY_BY_KEY = new Map(EXPENSE_CATEGORIES.map(category => [category.key, category]))

export const categoryOf = (key: string): ExpenseCategory => CATEGORY_BY_KEY.get(key) ?? expenseFail('EXPENSE_CATEGORY_INVALID', `Categoría de gasto desconocida: «${key}»`)

export const PAYMENT_MODES = ['CASH', 'BANK', 'CREDIT'] as const
export type PaymentMode = typeof PAYMENT_MODES[number]
/** Documento del gasto: los tipos del proveedor más «sin documento» (no permite IVA descontable). */
export const EXPENSE_DOC_KINDS = [...SUPPLIER_DOC_KINDS, 'NO_DOCUMENT'] as const
export type ExpenseDocKind = typeof EXPENSE_DOC_KINDS[number]
export const TAX_TREATMENTS = ['DEDUCTIBLE', 'NON_RECOVERABLE'] as const
export type TaxTreatment = typeof TAX_TREATMENTS[number]

export interface ExpenseLineInput { categoryKey: string, description: string, amount: string, taxAmount?: string | null, taxTreatment?: TaxTreatment | null }
export interface ExpenseInput {
  thirdPartyId?: string | null
  docKind: ExpenseDocKind
  docPrefix?: string | null
  docNumber?: string | null
  issueDate: string
  dueDate?: string | null
  accountingDate?: string | null
  paymentMode: PaymentMode
  sessionId?: string | null
  reference?: string | null
  notes?: string | null
  lines: ExpenseLineInput[]
}

export interface ExpenseLine {
  categoryKey: string
  concept: Concept
  description: string
  baseMinor: bigint
  taxMinor: bigint
  deductibleMinor: bigint
  nonRecoverableMinor: bigint
}
export interface ExpenseTotals { subtotalMinor: bigint, taxMinor: bigint, deductibleMinor: bigint, nonRecoverableMinor: bigint, totalMinor: bigint }

export const MAX_LINES = 50
const MAX_MINOR = 9_000_000_000_000_00n
const money = (raw: string | null | undefined, label: string, allowZero: boolean): bigint => {
  let value: bigint

  try { value = minor(String(raw ?? '').trim(), label) } catch { return expenseFail('EXPENSE_AMOUNT_INVALID', `${label}: valor inválido (máximo dos decimales)`) }
  if (value < 0n || (!allowZero && value === 0n) || value > MAX_MINOR) expenseFail('EXPENSE_AMOUNT_INVALID', `${label}: el valor debe ${allowZero ? 'no ser negativo' : 'ser positivo'} y razonable`)

  return value
}

/** Valida y calcula las líneas en centavos exactos. El IVA descontable exige un documento que lo soporte (nunca se asume). */
export function buildLines (input: ExpenseInput): { lines: ExpenseLine[], totals: ExpenseTotals } {
  if (!Array.isArray(input.lines) || input.lines.length === 0) expenseFail('EXPENSE_LINES_REQUIRED', 'Agrega al menos una línea de gasto')
  if (input.lines.length > MAX_LINES) expenseFail('EXPENSE_LINES_TOO_MANY', `Máximo ${MAX_LINES} líneas por gasto`)
  const supports = input.docKind !== 'NO_DOCUMENT' && DOC_KINDS_SUPPORTING_DEDUCTION.has(input.docKind as SupplierDocKind)
  const lines = input.lines.map((line, index): ExpenseLine => {
    const label = `Línea ${index + 1}`
    const category = categoryOf(String(line.categoryKey ?? ''))
    const description = String(line.description ?? '').trim()

    if (description.length < 1 || description.length > 200) expenseFail('EXPENSE_DESCRIPTION_INVALID', `${label}: describe el gasto (hasta 200 caracteres)`)
    const baseMinor = money(line.amount, `${label}: valor`, false)
    const taxMinor = money(line.taxAmount ?? '0', `${label}: impuesto`, true)
    const treatment = line.taxTreatment ?? 'NON_RECOVERABLE'

    if (!TAX_TREATMENTS.includes(treatment)) expenseFail('EXPENSE_TAX_TREATMENT_INVALID', `${label}: tratamiento de impuesto inválido`)
    if (treatment === 'DEDUCTIBLE' && taxMinor > 0n && !supports) {
      expenseFail('EXPENSE_DOC_NOT_SUPPORTING', `${label}: el IVA solo es descontable con factura, documento soporte o documento equivalente`)
    }
    const deductibleMinor = treatment === 'DEDUCTIBLE' ? taxMinor : 0n

    return { categoryKey: category.key, concept: category.concept, description, baseMinor, taxMinor, deductibleMinor, nonRecoverableMinor: taxMinor - deductibleMinor }
  })
  const sum = (pick: (line: ExpenseLine) => bigint): bigint => lines.reduce((total, line) => total + pick(line), 0n)
  const subtotalMinor = sum(line => line.baseMinor)
  const taxMinor = sum(line => line.taxMinor)
  const totals = { subtotalMinor, taxMinor, deductibleMinor: sum(line => line.deductibleMinor), nonRecoverableMinor: sum(line => line.nonRecoverableMinor), totalMinor: subtotalMinor + taxMinor }

  if (totals.totalMinor > MAX_MINOR) expenseFail('EXPENSE_AMOUNT_INVALID', 'El total del gasto es demasiado grande')

  return { lines, totals }
}

export interface ExpenseFacts {
  expenseId: string
  number: number
  accountingDate: string
  createdBy: string
  thirdPartyId: string | null
  supplierName: string | null
  mode: PaymentMode
  lines: readonly ExpenseLine[]
  totalMinor: bigint
  deductibleMinor: bigint
}

/**
 * Asiento del gasto. Débito por concepto (base + IVA no recuperable) y IVA descontable (240810); crédito según el
 * pago: banco (contado), cuenta por pagar con tercero (crédito) o la cuenta de gastos operativos (efectivo: el
 * movimiento de caja ya hizo Dr 5195 / Cr 1105 y este asiento reclasifica a la categoría).
 */
export function expenseEntry (facts: ExpenseFacts): EntryDraft | null {
  const dims = { thirdPartyId: facts.thirdPartyId }
  const cash = facts.mode === 'CASH'
  const byConcept = new Map<Concept, bigint>()

  for (const line of facts.lines) {
    // Efectivo: lo que ya es 5195 quedó contabilizado por el movimiento de caja; solo se reclasifica el resto.
    if (cash && line.concept === 'OPERATING_EXPENSES') continue
    byConcept.set(line.concept, (byConcept.get(line.concept) ?? 0n) + line.baseMinor + line.nonRecoverableMinor)
  }
  const lines: DraftLine[] = [...byConcept.entries()].map(([concept, amount]) => debit(concept, amount, { ...dims, memo: 'Gasto' }))

  if (facts.deductibleMinor > 0n) lines.push(debit('TAX_RECEIVABLE_VAT', facts.deductibleMinor, { ...dims, memo: 'IVA descontable del gasto' }))
  if (cash) {
    const reclassified = lines.reduce((total, line) => total + line.debitMinor, 0n)

    if (reclassified === 0n) return null
    lines.push(credit('OPERATING_EXPENSES', reclassified, { ...dims, memo: 'Reclasificación del gasto en efectivo' }))
  } else if (facts.mode === 'BANK') lines.push(credit('BANK_ACCOUNT', facts.totalMinor, { ...dims, memo: 'Pago por banco' }))
  else lines.push(credit('ACCOUNTS_PAYABLE', facts.totalMinor, { ...dims, memo: 'Gasto a crédito' }))

  return {
    sourceType: 'EXPENSE_DOCUMENT',
    sourceId: facts.expenseId,
    accountingDate: facts.accountingDate,
    description: `Gasto #${facts.number}${facts.supplierName ? ` · ${facts.supplierName}` : ''}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines
  }
}

export interface ExpensePaymentFacts { paymentId: string, number: number, expenseNumber: number, accountingDate: string, createdBy: string, thirdPartyId: string, method: 'CASH' | 'BANK', amountMinor: bigint }

/** Pago de un gasto a crédito. Banco: Dr 2205 / Cr 111005. Efectivo: el movimiento de caja ya hizo Dr 1330 / Cr 1105; aquí Dr 2205 / Cr 1330. */
export function expensePaymentEntry (facts: ExpensePaymentFacts): EntryDraft {
  return {
    sourceType: 'EXPENSE_PAYMENT',
    sourceId: facts.paymentId,
    accountingDate: facts.accountingDate,
    description: `Pago del gasto #${facts.expenseNumber}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('ACCOUNTS_PAYABLE', facts.amountMinor, { thirdPartyId: facts.thirdPartyId, memo: 'Pago de gasto a crédito' }),
      facts.method === 'BANK'
        ? credit('BANK_ACCOUNT', facts.amountMinor, { thirdPartyId: facts.thirdPartyId, memo: 'Pago por banco' })
        : credit('SUPPLIER_ADVANCES', facts.amountMinor, { memo: 'Aplica el movimiento de caja' })
    ]
  }
}
