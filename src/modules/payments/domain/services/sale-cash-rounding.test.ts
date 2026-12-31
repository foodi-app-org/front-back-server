import { formatPesos, saleCashRounding } from './sale-cash-rounding'

const cash = (applied: string, settled: string, rounding: string, extra: Record<string, unknown> = {}) => ({
  paymentKind: 'CASH' as const, direction: 'COLLECTION' as const, status: 'CONFIRMED' as const,
  amountAppliedMinor: applied, settlementAmountMinor: settled, roundingDeltaMinor: rounding, ...extra
})

describe('saleCashRounding', () => {
  it('marca el redondeo y lo explica', () => {
    const view = saleCashRounding([cash('1002000', '1000000', '-2000')])

    expect(view).toEqual({
      applied: true, saleTotalMinor: '1002000', collectedMinor: '1000000', roundingMinor: '-2000',
      message: 'Hubo redondeo de efectivo a favor del cliente: la venta es de $ 10.020 y se cobraron $ 10.000 en efectivo. La diferencia ($ 20) se registró como redondeo de efectivo (cuenta 5395).'
    })
  })

  it('redondeo hacia arriba: delta positivo, a favor del comercio', () => {
    expect(saleCashRounding([cash('1002000', '1005000', '3000')])).toEqual({
      applied: true, saleTotalMinor: '1002000', collectedMinor: '1005000', roundingMinor: '3000',
      message: 'Hubo redondeo de efectivo a favor del comercio: la venta es de $ 10.020 y se cobraron $ 10.050 en efectivo. La diferencia ($ 30) se registró como redondeo de efectivo (cuenta 5395).'
    })
  })

  it('sin redondeo: applied false y sin mensaje', () => {
    expect(saleCashRounding([cash('1000000', '1000000', '0')])).toMatchObject({ applied: false, roundingMinor: '0', message: null })
  })

  it('ignora devoluciones, pagos no confirmados y medios distintos de efectivo', () => {
    expect(saleCashRounding([
      cash('1002000', '1000000', '-2000'),
      cash('1000000', '1000000', '0', { direction: 'REFUND' }),
      cash('500000', '500000', '0', { status: 'CANCELLED' })
    ])).toMatchObject({ saleTotalMinor: '1002000', collectedMinor: '1000000', roundingMinor: '-2000' })
    expect(saleCashRounding([cash('1002000', '1002000', '0', { paymentKind: 'CARD' })])).toBeNull()
    expect(saleCashRounding([])).toBeNull()
  })

  it('rechaza evidencia que no cuadra', () => {
    expect(() => saleCashRounding([cash('1002000', '1000000', '-1000')])).toThrow('no cuadra')
  })

  it('formatea pesos con centavos', () => {
    expect(formatPesos(1002050n)).toBe('$ 10.020,50')
    expect(formatPesos(-2000n)).toBe('-$ 20')
  })

  it('pagos mixtos: suma solo los cobros en efectivo confirmados', () => {
    expect(saleCashRounding([
      cash('600000', '600000', '0'),
      cash('402000', '400000', '-2000'),
      cash('300000', '300000', '0', { paymentKind: 'CARD' }),
      cash('100000', '100000', '0', { status: 'PENDING' })
    ])).toMatchObject({ applied: true, saleTotalMinor: '1002000', collectedMinor: '1000000', roundingMinor: '-2000' })
  })

  it('rechaza importes que no son enteros en unidades menores', () => {
    expect(() => saleCashRounding([cash('10.5', '10', '0')])).toThrow('inválido')
  })
})
