import {
 buildKpiMetric, revenueExcludingTaxMinor, roundMoney, toMinor
} from './kpi.math'

describe('kpi.math', () => {
  describe('buildKpiMetric', () => {
    it('computes a positive percentage change', () => {
      const m = buildKpiMetric(150, 100)

      expect(m.percentageChange).toBe(50)
      expect(m.trend).toBe('up')
    })

    it('computes a negative percentage change', () => {
      const m = buildKpiMetric(80, 100)

      expect(m.percentageChange).toBe(-20)
      expect(m.trend).toBe('down')
    })

    it('reports flat when both periods are zero', () => {
      const m = buildKpiMetric(0, 0)

      expect(m.percentageChange).toBe(0)
      expect(m.trend).toBe('flat')
    })

    it('does not divide by zero when previous is zero and current grows', () => {
      const m = buildKpiMetric(42, 0)

      expect(m.percentageChange).toBeNull()
      expect(m.trend).toBe('up')
    })

    it('returns unknown when previous is null (no history)', () => {
      const m = buildKpiMetric(42, null)

      expect(m.percentageChange).toBeNull()
      expect(m.previousValue).toBeNull()
      expect(m.trend).toBe('unknown')
    })

    it('never returns Infinity or NaN', () => {
      const a = buildKpiMetric(Number.POSITIVE_INFINITY, 100)

      expect(Number.isFinite(a.value)).toBe(true)
      const b = buildKpiMetric(100, Number.NaN)

      expect(b.percentageChange).toBeNull()
    })

    it('reports flat for equal values', () => {
      const m = buildKpiMetric(100, 100)

      expect(m.percentageChange).toBe(0)
      expect(m.trend).toBe('flat')
    })
  })

  describe('roundMoney', () => {
    it('rounds to two decimals', () => {
      expect(roundMoney(10.129)).toBe(10.13)
      expect(roundMoney(10.124)).toBe(10.12)
    })
    it('guards non-finite values', () => {
      expect(roundMoney(Number.NaN)).toBe(0)
      expect(roundMoney(Number.POSITIVE_INFINITY)).toBe(0)
    })
  })

  describe('ingreso sin impuestos (ACC-1)', () => {
    it('venta INC $899 sin otras ventas → ingreso 832,41', () => {
      expect(revenueExcludingTaxMinor(89900n, 6659n)).toBe(83241n)
    })

    it('D3: el IVA del domicilio no se resta del ingreso de la mercancía', () => {
      expect(revenueExcludingTaxMinor(1080000n, 80000n)).toBe(1000000n)
    })

    it('toMinor normaliza SUM de SQL', () => {
      expect(toMinor(null)).toBe(0n)
      expect(toMinor('174259')).toBe(174259n)
      expect(toMinor(66)).toBe(66n)
    })
  })
})
