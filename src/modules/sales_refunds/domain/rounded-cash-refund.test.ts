import { roundedCashRefund } from './refund-math'

const base = { netMinor: 1004900n, physicalNetMinor: 1000000n, unitMinor: 5000n }

describe('roundedCashRefund', () => {
  it('la suma de los pasos es exactamente el efectivo cobrado y nunca lo supera', () => {
    const steps = [502500n, 2n, 500000n, 2398n]
    let before = 0n
    let delivered = 0n

    for (const amount of steps) {
      const physical = roundedCashRefund({ ...base, refundedBeforeMinor: before, amountMinor: amount })

      expect(physical).toBeGreaterThanOrEqual(0n)
      delivered += physical
      before += amount
      expect(delivered).toBeLessThanOrEqual(base.physicalNetMinor)
    }
    expect(before).toBe(base.netMinor)
    expect(delivered).toBe(base.physicalNetMinor)
  })

  it('un paso intermedio puede no entregar efectivo; el cierre lo compensa', () => {
    expect(roundedCashRefund({ ...base, refundedBeforeMinor: 0n, amountMinor: 3000n })).toBe(0n)
    expect(roundedCashRefund({ ...base, refundedBeforeMinor: 3000n, amountMinor: 1001900n })).toBe(1000000n)
  })

  it('devolución total de una vez entrega lo cobrado', () => {
    expect(roundedCashRefund({ ...base, refundedBeforeMinor: 0n, amountMinor: base.netMinor })).toBe(base.physicalNetMinor)
  })

  it('si lo cobrado por la mercancía no es múltiplo (domicilio impar), el cierre se limita a denominaciones', () => {
    const odd = { netMinor: 1004900n, physicalNetMinor: 1000300n, unitMinor: 5000n }

    expect(roundedCashRefund({ ...odd, refundedBeforeMinor: 0n, amountMinor: odd.netMinor })).toBe(1000000n)
    const first = roundedCashRefund({ ...odd, refundedBeforeMinor: 0n, amountMinor: 502500n })
    const last = roundedCashRefund({ ...odd, refundedBeforeMinor: 502500n, amountMinor: 502400n })

    expect((first + last) % 5000n).toBe(0n)
    expect(last % 5000n).toBe(0n)
  })

  describe('cobro redondeado hacia arriba (a favor del comercio)', () => {
    const up = { netMinor: 1002000n, physicalNetMinor: 1005000n, unitMinor: 5000n }

    it('la devolución total entrega todo lo cobrado, incluido el excedente', () => {
      expect(roundedCashRefund({ ...up, refundedBeforeMinor: 0n, amountMinor: up.netMinor })).toBe(1005000n)
    })

    it('el excedente solo vuelve al devolver toda la mercancía y la suma nunca supera lo cobrado', () => {
      const steps = [501000n, 500000n, 1000n]
      let before = 0n
      let delivered = 0n

      for (const [index, amount] of steps.entries()) {
        const physical = roundedCashRefund({ ...up, refundedBeforeMinor: before, amountMinor: amount })

        expect(physical).toBeGreaterThanOrEqual(0n)
        expect(physical % up.unitMinor).toBe(0n)
        delivered += physical
        before += amount
        if (index < steps.length - 1) expect(delivered).toBeLessThanOrEqual(before)
      }
      expect(delivered).toBe(up.physicalNetMinor)
    })

    it('con propina impar el cierre se limita a denominaciones del turno', () => {
      const odd = { netMinor: 1002000n, physicalNetMinor: 1004000n, unitMinor: 5000n }

      expect(roundedCashRefund({ ...odd, refundedBeforeMinor: 0n, amountMinor: odd.netMinor })).toBe(1000000n)
    })
  })

  it('rechaza importes fuera de rango', () => {
    expect(() => roundedCashRefund({ ...base, refundedBeforeMinor: 1000000n, amountMinor: 10000n })).toThrow('Importe de devolución inválido')
    expect(() => roundedCashRefund({ ...base, physicalNetMinor: -1n, refundedBeforeMinor: 0n, amountMinor: 1n })).toThrow()
    expect(() => roundedCashRefund({ ...base, unitMinor: 0n, refundedBeforeMinor: 0n, amountMinor: 1n })).toThrow()
  })
})
