/**
 * Movimientos de caja que nacen de un documento de otro módulo. El módulo dueño escribe su clave de idempotencia con
 * un prefijo fijo, persistido en el movimiento: basta para reconocerlo sin leer tablas de compras ni de gastos.
 */
export type MovementDocument = 'SUPPLIER_PAYMENT' | 'EXPENSE' | 'EXPENSE_PAYMENT'

const PREFIXES: ReadonlyArray<readonly [prefix: string, document: MovementDocument]> = [
  ['supplier-payment:', 'SUPPLIER_PAYMENT'],
  ['expense:', 'EXPENSE'],
  ['expense-payment:', 'EXPENSE_PAYMENT']
]

export const documentOfMovement = (movement: { idempotencyKey: string }): MovementDocument | null =>
  PREFIXES.find(([prefix]) => movement.idempotencyKey.startsWith(prefix))?.[1] ?? null

/** Dónde se corrige cada documento: la caja sola devolvería el efectivo y dejaría el documento como pagado. */
export const DOCUMENT_REVERSAL_HINT: Record<MovementDocument, string> = {
  SUPPLIER_PAYMENT: 'Este movimiento es un pago a proveedor registrado en Compras. Anúlalo en Cuentas por pagar › Pagos: el efectivo vuelve a la caja y la factura recupera su saldo',
  EXPENSE: 'Este movimiento es un gasto registrado en Compras › Gastos. Anúlalo desde ese gasto: el efectivo vuelve a la caja y el gasto queda anulado',
  EXPENSE_PAYMENT: 'Este movimiento es el pago de un gasto a crédito registrado en Compras › Gastos. Anúlalo desde ese gasto: el efectivo vuelve a la caja y el gasto vuelve a deberlo'
}
