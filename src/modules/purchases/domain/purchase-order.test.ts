import {
 assertTransition, estimatedTaxMinor, priceLines, receivingStatus, sumMinor
} from './purchase-order'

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

describe('splitTaxIncluded (D-01: costo con impuesto incluido)', () => {
  const { splitTaxIncluded, estimatedTaxMinor } = require('./purchase-order') as typeof import('./purchase-order')
  const at = new Date('2026-03-31T12:00:00-05:00')

  it.each([
    ['IVA_19', 1_190_000n, 10, 1_000_000n, 1_900_000n],
    ['IVA_5', 1_050_000n, 10, 1_000_000n, 500_000n],
    ['IVA_19', 1_100_000n, 3, 924_370n, 3_300_000n - 924_370n * 3n],
    ['IVA_EXCLUIDO', 1_000_000n, 10, 1_000_000n, 0n],
    ['NO_GRAVADO', 1_000_000n, 4, 1_000_000n, 0n]
  ] as const)('%s: costo %s × %s → base unitaria %s e impuesto %s; base + impuesto = facturado', (code, gross, qty, unit, tax) => {
    const split = splitTaxIncluded(code, gross, qty, at)

    expect(split).toEqual({ unitPriceMinor: unit, taxMinor: tax })
    expect(split.unitPriceMinor * BigInt(qty) + split.taxMinor).toBe(gross * BigInt(qty))
    // El impuesto declarado queda dentro de la tolerancia del registro ($1) frente al calculado por tarifa.
    const computed = estimatedTaxMinor(code, split.unitPriceMinor * BigInt(qty), qty, at)

    expect(split.taxMinor > computed ? split.taxMinor - computed : computed - split.taxMinor).toBeLessThanOrEqual(100n)
  })
  it('sin impuesto declarado no inventa uno; costo menor que un impuesto por unidad se rechaza', () => {
    expect(splitTaxIncluded(null, 1_000n, 2, at)).toEqual({ unitPriceMinor: 1_000n, taxMinor: 0n })
    expect(() => splitTaxIncluded('INC_BOLSA', 1n, 1, at)).toThrow()
  })
})
