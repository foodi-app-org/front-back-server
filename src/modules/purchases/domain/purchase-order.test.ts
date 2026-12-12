import { assertTransition, estimatedTaxMinor, priceLines, receivingStatus, sumMinor } from './purchase-order'

const at = new Date('2026-12-09T15:00:00Z')

describe('purchase-order domain', () => {
  it('valora líneas con el motor: base exacta e IVA half-up por línea (escenario A: 10 u × 6.000 + IVA 19 %)', () => {
    const [line] = priceLines([{ unitType: 'PRODUCT', unitId: 'p1', qty: 10, unitPrice: '6000', taxCode: 'IVA_19' }], at)
    expect(line.baseMinor).toBe(6_000_000n)
    expect(line.taxMinor).toBe(1_140_000n)
    // 3 × 33,33 = 99,99; 19 % = 18,9981 → 19,00
    expect(estimatedTaxMinor('IVA_19', 9_999n, 3, at)).toBe(1_900n)
    expect(estimatedTaxMinor('INC_8', 10_000n, 1, at)).toBe(800n)
    expect(estimatedTaxMinor('IVA_EXCLUIDO', 10_000n, 1, at)).toBe(0n)
    expect(estimatedTaxMinor(null, 10_000n, 1, at)).toBe(0n)
    expect(sumMinor([1n, 2n, 3n])).toBe(6n)
  })

  it('rechaza orden vacía, cantidad fraccionaria, precio con tres decimales, unidad repetida y tributo desconocido', () => {
    const ok = { unitType: 'PRODUCT' as const, unitId: 'p1', qty: 1, unitPrice: '10' }
    expect(() => priceLines([], at)).toThrow(expect.objectContaining({ code: 'PURCHASE_ORDER_EMPTY' }))
    expect(() => priceLines([{ ...ok, qty: 1.5 }], at)).toThrow(expect.objectContaining({ code: 'PURCHASE_LINE_QTY_INVALID' }))
    expect(() => priceLines([{ ...ok, unitPrice: '1.005' }], at)).toThrow(expect.objectContaining({ code: 'PURCHASE_LINE_PRICE_INVALID' }))
    expect(() => priceLines([ok, ok], at)).toThrow(expect.objectContaining({ code: 'PURCHASE_LINE_DUPLICATE' }))
    expect(() => priceLines([{ ...ok, taxCode: 'IVA_7' }], at)).toThrow(expect.objectContaining({ code: 'PURCHASE_LINE_TAX_INVALID' }))
  })

  it('máquina de estados: solo borrador se aprueba o edita; recibida no se cancela', () => {
    expect(() => assertTransition('approve', 'DRAFT')).not.toThrow()
    expect(() => assertTransition('edit', 'APPROVED')).toThrow(expect.objectContaining({ code: 'PURCHASE_ORDER_INVALID_STATUS' }))
    expect(() => assertTransition('cancel', 'PARTIALLY_RECEIVED')).toThrow(expect.objectContaining({ code: 'PURCHASE_ORDER_INVALID_STATUS' }))
    expect(() => assertTransition('close', 'PARTIALLY_RECEIVED')).not.toThrow()
    expect(receivingStatus([{ qtyOrdered: 100, qtyReceived: 60 }])).toBe('PARTIALLY_RECEIVED')
    expect(receivingStatus([{ qtyOrdered: 100, qtyReceived: 100 }])).toBe('RECEIVED')
    expect(receivingStatus([{ qtyOrdered: 100, qtyReceived: 0 }])).toBe('APPROVED')
  })
})
