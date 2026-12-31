/**
 * Estado de facturación de una recepción, derivado de sus líneas (no se persiste).
 * Pendiente por facturar = recibido − facturado − devuelto (misma regla del reporte `receiptsNotInvoiced`, 220510).
 * Una recepción revertida ya no tiene mercancía en inventario: no aplica facturación.
 */
export type ReceiptBillingStatus = 'NOT_INVOICED' | 'PARTIALLY_INVOICED' | 'INVOICED' | 'RETURNED' | 'NOT_APPLICABLE'

export interface ReceiptQuantities {
  units: number
  invoicedUnits: number
  returnedUnits: number
  pendingUnits: number
}

export const RECEIPT_STATUSES = ['POSTED', 'REVERSED'] as const
export type ReceiptStatus = typeof RECEIPT_STATUSES[number]

export const RECEIPT_SORTS = ['NUMBER', 'DATE', 'COST'] as const
export type ReceiptSort = typeof RECEIPT_SORTS[number]

/** Pendiente de una línea; nunca negativo aunque un dato heredado exceda lo recibido. */
export const linePending = (line: { qty: number, qtyInvoiced: number, qtyReturned: number }): number =>
  Math.max(0, line.qty - line.qtyInvoiced - line.qtyReturned)

/**
 * Valor por facturar de una línea en unidades mínimas: pendiente × costo unitario (misma regla de `summary.pendingValue`
 * y del reporte `receiptsNotInvoiced`). Cero si la recepción no está registrada (POSTED).
 */
export const linePendingValueMinor = (status: string, line: { qty: number, qtyInvoiced: number, qtyReturned: number, unitCostMinor: bigint }): bigint =>
  status === 'POSTED' ? BigInt(linePending(line)) * line.unitCostMinor : 0n

export const receiptPendingValueMinor = (status: string, lines: ReadonlyArray<{ qty: number, qtyInvoiced: number, qtyReturned: number, unitCostMinor: bigint }>): bigint =>
  lines.reduce((sum, line) => sum + linePendingValueMinor(status, line), 0n)

export function receiptQuantities (status: string, lines: ReadonlyArray<{ qty: number, qtyInvoiced: number, qtyReturned: number }>): ReceiptQuantities {
  const totals = lines.reduce((sum, line) => ({
    units: sum.units + line.qty,
    invoicedUnits: sum.invoicedUnits + line.qtyInvoiced,
    returnedUnits: sum.returnedUnits + line.qtyReturned,
    pendingUnits: sum.pendingUnits + linePending(line)
  }), { units: 0, invoicedUnits: 0, returnedUnits: 0, pendingUnits: 0 })

  return status === 'POSTED' ? totals : { ...totals, pendingUnits: 0 }
}

export function receiptBillingStatus (status: string, quantities: ReceiptQuantities): ReceiptBillingStatus {
  if (status !== 'POSTED') return 'NOT_APPLICABLE'
  if (quantities.pendingUnits === 0) {
    if (quantities.invoicedUnits > 0) return 'INVOICED'

    return quantities.returnedUnits > 0 ? 'RETURNED' : 'NOT_APPLICABLE'
  }

  return quantities.invoicedUnits > 0 ? 'PARTIALLY_INVOICED' : 'NOT_INVOICED'
}
