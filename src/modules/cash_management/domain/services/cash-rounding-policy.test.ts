import { cashPayment, DEFAULT_POLICY, physicalTotal } from './cash-money'

const down = { ...DEFAULT_POLICY, rule: 'DOWN' as const }

describe('política de redondeo de efectivo', () => {
  it('REJECT rechaza totales no representables; DOWN cobra el múltiplo inferior', () => {
    expect(() => physicalTotal(1002000n, DEFAULT_POLICY)).toThrow('acepta el redondeo')
    expect(physicalTotal(1002000n, down)).toBe(1000000n)
    expect(physicalTotal(1000000n, DEFAULT_POLICY)).toBe(1000000n)
  })

  it('nunca redondea una venta a $0', () => {
    expect(() => physicalTotal(3000n, down)).toThrow('moneda mínima')
    expect(() => cashPayment(4999n, 0n, down)).toThrow('moneda mínima')
    expect(physicalTotal(0n, down)).toBe(0n)
  })

  it('el vuelto se calcula sobre lo cobrado y el delta es físico − aplicado', () => {
    expect(cashPayment(1002000n, 1100000n, down)).toEqual({
      amountAppliedMinor: '1002000', settlementAmountMinor: '1000000', cashTenderedMinor: '1100000', cashChangeMinor: '100000', roundingDeltaMinor: '-2000'
    })
    expect(() => cashPayment(1002000n, 999900n, down)).toThrow()
  })
})
