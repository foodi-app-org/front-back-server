import {
 linePendingValueMinor, receiptBillingStatus, receiptPendingValueMinor, receiptQuantities
} from './goods-receipt'

const line = (qty: number, qtyInvoiced = 0, qtyReturned = 0) => ({ qty, qtyInvoiced, qtyReturned })

describe('estado de facturación de la recepción', () => {
  it('sin facturar: todo pendiente', () => {
    const quantities = receiptQuantities('POSTED', [line(6), line(4)])

    expect(quantities).toEqual({ units: 10, invoicedUnits: 0, returnedUnits: 0, pendingUnits: 10 })
    expect(receiptBillingStatus('POSTED', quantities)).toBe('NOT_INVOICED')
  })

  it('parcial: facturado y pendiente a la vez; lo devuelto no cuenta como pendiente', () => {
    const quantities = receiptQuantities('POSTED', [line(6, 4), line(4, 0, 1)])

    expect(quantities.pendingUnits).toBe(5)
    expect(receiptBillingStatus('POSTED', quantities)).toBe('PARTIALLY_INVOICED')
  })

  it('facturada: sin pendiente y con unidades facturadas', () => {
    expect(receiptBillingStatus('POSTED', receiptQuantities('POSTED', [line(6, 5, 1)]))).toBe('INVOICED')
  })

  it('devuelta: todo salió por devolución sin facturar', () => {
    expect(receiptBillingStatus('POSTED', receiptQuantities('POSTED', [line(3, 0, 3)]))).toBe('RETURNED')
  })

  it('revertida: no aplica y no aporta pendiente', () => {
    const quantities = receiptQuantities('REVERSED', [line(6)])

    expect(quantities.pendingUnits).toBe(0)
    expect(receiptBillingStatus('REVERSED', quantities)).toBe('NOT_APPLICABLE')
  })

  it('pendiente nunca negativo con datos inconsistentes', () => {
    expect(receiptQuantities('POSTED', [line(2, 3)]).pendingUnits).toBe(0)
  })

  it('valor por facturar: pendiente × costo por línea, sin negativos; 0 si no está registrada', () => {
    const lines = [{ ...line(6, 4), unitCostMinor: 1050n }, { ...line(4, 0, 1), unitCostMinor: 333n }, { ...line(2, 3), unitCostMinor: 999n }, { ...line(3, 0, 3), unitCostMinor: 700n }]

    expect(lines.map(row => linePendingValueMinor('POSTED', row))).toEqual([2100n, 999n, 0n, 0n])
    expect(receiptPendingValueMinor('POSTED', lines)).toBe(3099n)
    expect(receiptPendingValueMinor('REVERSED', lines)).toBe(0n)
    expect(linePendingValueMinor('REVERSED', lines[0])).toBe(0n)
    expect(receiptPendingValueMinor('POSTED', [])).toBe(0n)
  })
})
