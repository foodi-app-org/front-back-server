import {
 checkInvoicedTax, destinationMatters, dueDateOf, resolvePurchaseLineTax, signedDivHalfUp, splitCostDelta, splitReturnCost
} from './supplier-invoice'

const retail = { vatResponsible: true, activity: 'RETAIL_IVA' as const, isFranchise: false }

describe('factura de proveedor — reglas', () => {
  it('§46.4: descontable solo con documento soporte, IVA, comprador responsable y destino gravado', () => {
    const base = { buyer: retail, docKind: 'ELECTRONIC_INVOICE' as const, family: 'IVA' as const, destination: 'TAXED' as const, taxMinor: 1900n }

    expect(resolvePurchaseLineTax(base)).toEqual({ deductibleMinor: 1900n, nonRecoverableMinor: 0n, reason: 'DEDUCTIBLE' })
    expect(resolvePurchaseLineTax({ ...base, docKind: 'POS_TICKET' }).reason).toBe('DOC_NOT_SUPPORTING')
    expect(resolvePurchaseLineTax({ ...base, family: 'INC' }).reason).toBe('NOT_VAT_FAMILY')
    expect(resolvePurchaseLineTax({ ...base, buyer: { ...retail, vatResponsible: false } }).reason).toBe('BUYER_NOT_VAT_RESPONSIBLE')
    expect(resolvePurchaseLineTax({ ...base, buyer: { ...retail, activity: 'RESTAURANT_INC' } })).toEqual({ deductibleMinor: 0n, nonRecoverableMinor: 1900n, reason: 'RESTAURANT_INC' })
    expect(resolvePurchaseLineTax({ ...base, buyer: { ...retail, activity: 'RESTAURANT_INC', isFranchise: true } }).reason).toBe('DEDUCTIBLE')
    expect(resolvePurchaseLineTax({ ...base, destination: 'EXCLUDED' }).reason).toBe('EXCLUDED_DESTINATION')
    expect(resolvePurchaseLineTax({ ...base, taxMinor: 0n }).reason).toBe('NO_TAX')
  })

  it('la destinación solo se exige cuando cambia el tratamiento del impuesto', () => {
    const buyer = { vatResponsible: true, activity: 'RETAIL_IVA' as const, isFranchise: false }

    expect(destinationMatters({ buyer, docKind: 'ELECTRONIC_INVOICE', family: 'IVA', taxMinor: 100n })).toBe(true)
    expect(destinationMatters({ buyer, docKind: 'ELECTRONIC_INVOICE', family: 'IVA', taxMinor: 0n })).toBe(false)
    expect(destinationMatters({ buyer, docKind: 'POS_TICKET', family: 'IVA', taxMinor: 100n })).toBe(false)
    expect(destinationMatters({ buyer, docKind: 'ELECTRONIC_INVOICE', family: 'INC', taxMinor: 100n })).toBe(false)
    expect(destinationMatters({ buyer: { ...buyer, vatResponsible: false }, docKind: 'ELECTRONIC_INVOICE', family: 'IVA', taxMinor: 100n })).toBe(false)
    expect(destinationMatters({ buyer: { ...buyer, activity: 'RESTAURANT_INC' }, docKind: 'ELECTRONIC_INVOICE', family: 'IVA', taxMinor: 100n })).toBe(false)
  })

  it('tolerancia de impuesto por línea', () => {
    expect(() => checkInvoicedTax(1_900_00n, 1_900_99n, 1)).not.toThrow()
    expect(() => checkInvoicedTax(1_900_00n, 1_901_01n, 1)).toThrow(expect.objectContaining({ code: 'PURCHASE_TAX_MISMATCH' }))
  })

  it('§45.5 escenario K: Δ repartido entre existencia y vendido; simétrico para Δ negativo; sin valor negativo', () => {
    expect(splitCostDelta(1_000n, 10, 10, 5_000n)).toEqual({ inStockMinor: 1_000n, soldMinor: 0n })
    expect(splitCostDelta(1_000n, 10, 4, 5_000n)).toEqual({ inStockMinor: 400n, soldMinor: 600n })
    expect(splitCostDelta(-1_000n, 10, 4, 5_000n)).toEqual({ inStockMinor: -400n, soldMinor: -600n })
    expect(splitCostDelta(-1_000n, 10, 10, 300n)).toEqual({ inStockMinor: -300n, soldMinor: -700n })
    expect(splitCostDelta(5n, 3, 0, 0n)).toEqual({ inStockMinor: 0n, soldMinor: 5n })
    // Devolución: solo al vaciar la existencia sale todo el valor de la capa.
    expect(splitReturnCost(1_000n, 4, 10, 5_000n)).toEqual({ inStockMinor: 1_000n, soldMinor: 0n })
    expect(splitReturnCost(1_000n, 10, 10, 1_500n)).toEqual({ inStockMinor: 1_500n, soldMinor: -500n })
    expect(splitReturnCost(2_000n, 10, 10, 1_500n)).toEqual({ inStockMinor: 1_500n, soldMinor: 500n })
    // Parcial que consumiría todo el valor (o más): sale al promedio; uno menos caro sale al costo de compra.
    expect(splitReturnCost(1_000n, 1, 2, 800n)).toEqual({ inStockMinor: 400n, soldMinor: 600n })
    expect(splitReturnCost(800n, 1, 2, 800n)).toEqual({ inStockMinor: 400n, soldMinor: 400n })
    expect(splitReturnCost(799n, 1, 2, 800n)).toEqual({ inStockMinor: 799n, soldMinor: 0n })
    expect(signedDivHalfUp(-5n, 2n)).toBe(-3n)
  })

  it('splitCostDelta conserva el delta exacto y rechaza estados o cantidades inválidas', () => {
    for (const [delta, qty, onHand, value] of [[7n, 3, 1, 5n], [-7n, 3, 1, 5n], [-9n, 3, 3, 2n]] as const) {
      const split = splitCostDelta(delta, qty, onHand, value)

      expect(split.inStockMinor + split.soldMinor).toBe(delta)
      expect(value + split.inStockMinor).toBeGreaterThanOrEqual(0n)
    }
    expect(() => splitCostDelta(1n, 0, 0, 0n)).toThrow(expect.objectContaining({ code: 'PURCHASE_LINE_QTY_INVALID' }))
    expect(() => splitCostDelta(1n, 2, -1, 0n)).toThrow(expect.objectContaining({ code: 'VALUATION_STATE_INVALID' }))
    expect(() => splitCostDelta(1n, 2, 1, -1n)).toThrow(expect.objectContaining({ code: 'VALUATION_STATE_INVALID' }))
  })

  it('vencimiento por plazo', () => {
    expect(dueDateOf('2026-12-20', 30)).toBe('2027-01-19')
    expect(dueDateOf('2026-12-20', 0)).toBe('2026-12-20')
  })
})
