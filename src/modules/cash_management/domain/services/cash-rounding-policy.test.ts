import {
 cashPayment, DEFAULT_POLICY, physicalTotal
} from './cash-money'

const down = { ...DEFAULT_POLICY, rule: 'DOWN' as const }
const up = { ...DEFAULT_POLICY, rule: 'UP' as const }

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

  it('UP cobra el múltiplo superior (a favor del comercio) y el delta es positivo', () => {
    expect(physicalTotal(1002000n, up)).toBe(1005000n)
    expect(physicalTotal(1000000n, up)).toBe(1000000n)
    expect(cashPayment(1002000n, 1100000n, up)).toEqual({
      amountAppliedMinor: '1002000', settlementAmountMinor: '1005000', cashTenderedMinor: '1100000', cashChangeMinor: '95000', roundingDeltaMinor: '3000'
    })
    // El efectivo debe cubrir lo redondeado, no el total.
    expect(() => cashPayment(1002000n, 1000000n, up)).toThrow('Efectivo insuficiente')
  })

  it('UP permite cobrar un total menor que la moneda mínima; un total en cero no se redondea', () => {
    expect(physicalTotal(3000n, up)).toBe(5000n)
    expect(physicalTotal(0n, up)).toBe(0n)
  })
})
