/**
 * Notas crédito sucesivas sobre UNA línea de factura de proveedor: prorrateo del impuesto y del IVA descontable.
 *
 * Código real ejecutado: `divHalfUp` (inventory_valuation/domain/valuation.ts), la misma división que usa `share`.
 * Transcrito: validación y prorrateo de `SequelizeSupplierCreditNoteRepository.create`
 * (purchases/infrastructure/repositories/sequelize-supplier-credit-note.repository.ts): tope por línea
 * (`PURCHASE_CREDIT_EXCEEDS_LINE`), reparto del impuesto y tope por saldo (`PURCHASE_CREDIT_EXCEEDS_BALANCE`).
 * Cada nota es una transacción con la factura bloqueada.
 *
 * Cotas: una línea de base 3 centavos, impuesto 1 o 2 (todo descontable), sin pagos, notas de base 1|2|3.
 * Fuera del modelo: devolución física (cantidades), varias líneas, pagos aplicados entre notas.
 */
import { divHalfUp } from '../../../src/modules/inventory_valuation/domain/valuation'

const LINE_BASE = 3n

/** Impuesto facturado de la línea; el modelo explora ambos. */
let lineTax: 1 | 2
let creditedBase = 0n
let creditedTax = 0n
let creditedDeductible = 0n
/** `creditedMinor` de la factura. */
let credited = 0n
/** Una nota dentro del tope de la línea fue rechazada por saldo sin que existan pagos. */
let blockedWithoutPayments = false

const share = (amount: bigint, part: bigint, whole: bigint): bigint => (whole === 0n ? 0n : divHalfUp(amount * part, whole))
const invoiceTotal = (): bigint => LINE_BASE + BigInt(lineTax)

export function creditNote (base: 1 | 2 | 3) {
  const baseMinor = BigInt(base)
  const remainingBase = LINE_BASE - creditedBase
  if (baseMinor > remainingBase) return // PURCHASE_CREDIT_EXCEEDS_LINE
  // El último abono de la base absorbe el residuo del impuesto; los demás van prorrateados y acotados a lo pendiente.
  const last = baseMinor === remainingBase
  const pendingTax = BigInt(lineTax) - creditedTax
  const pendingDeductible = BigInt(lineTax) - creditedDeductible
  const proportionalTax = share(BigInt(lineTax), baseMinor, LINE_BASE)
  const taxMinor = last ? pendingTax : proportionalTax > pendingTax ? pendingTax : proportionalTax
  const proportionalDeductible = share(BigInt(lineTax), baseMinor, LINE_BASE)
  const cappedDeductible = last ? pendingDeductible : proportionalDeductible > pendingDeductible ? pendingDeductible : proportionalDeductible
  const deductibleMinor = cappedDeductible > taxMinor ? taxMinor : cappedDeductible
  const total = baseMinor + taxMinor
  const balance = invoiceTotal() - credited
  if (total > balance) { blockedWithoutPayments = true; return } // PURCHASE_CREDIT_EXCEEDS_BALANCE
  creditedBase += baseMinor
  creditedTax += taxMinor
  creditedDeductible += deductibleMinor
  credited += total
}

/** Nunca se acredita más impuesto del facturado. */
export const taxCreditNeverAboveInvoiced = () => creditedTax <= BigInt(lineTax) && creditedDeductible <= creditedTax
export const creditNeverAboveInvoice = () => credited <= invoiceTotal()
/** Acreditada toda la base, queda acreditado todo el impuesto y la factura sin saldo. */
export const fullCreditLeavesNoBalance = () => creditedBase < LINE_BASE || (creditedTax === BigInt(lineTax) && credited === invoiceTotal())
/** Todo el IVA descontable de lo acreditado se revierte. */
export const fullCreditReversesAllDeductibleVat = () => creditedBase < LINE_BASE || creditedDeductible === BigInt(lineTax)
/** Sin pagos, ninguna nota dentro del tope de la línea queda bloqueada por saldo. */
export const roundingNeverBlocksACredit = () => !blockedWithoutPayments
