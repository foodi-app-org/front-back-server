import { bogotaDay, dateRange } from './reconciliation'
import { GetSalesReconciliationUseCase } from './use-cases/get-sales-reconciliation.usecase'

describe('D8: conciliación en la zona del comercio', () => {
  it('Bogotá por defecto: mismo rango que antes (UTC−5)', () => {
    const r = dateRange('2026-12-31', '2026-12-31')

    expect(r.start.toISOString()).toBe('2026-12-31T05:00:00.000Z')
    expect(r.endExclusive.toISOString()).toBe('2027-01-01T05:00:00.000Z')
    expect(r.timezone).toBe('America/Bogota')
    expect(bogotaDay('2027-01-01T04:30:00.000Z')).toBe('2026-12-31')
  })

  it('otra zona (Madrid, UTC+1 en invierno) no usa el −5 h fijo', () => {
    const r = dateRange('2026-12-31', '2026-12-31', 'Europe/Madrid')

    expect(r.start.toISOString()).toBe('2026-12-30T23:00:00.000Z')
    expect(r.endExclusive.toISOString()).toBe('2026-12-31T23:00:00.000Z')
    expect(bogotaDay('2026-12-31T23:30:00.000Z', 'Europe/Madrid')).toBe('2027-01-01')
  })

  it('valida fechas y el máximo de días', () => {
    expect(() => dateRange('2026-02-30', '2026-03-01')).toThrow('INVALID_DATE')
    expect(() => dateRange('2026-01-01', '2026-03-01')).toThrow('INVALID_RANGE')
    expect(() => dateRange('2026-01-02', '2026-01-01')).toThrow('INVALID_RANGE')
    expect(dateRange('2026-01-01', '2026-01-31').from).toBe('2026-01-01')
  })

  it('el caso de uso arma el rango y el reporte con la zona del comercio', async () => {
    const load = jest.fn(async () => [])
    const report = await new GetSalesReconciliationUseCase({ load } as never, async () => 'America/Lima').execute('2026-12-01', '2026-12-01')

    expect(load).toHaveBeenCalledWith(expect.objectContaining({ timezone: 'America/Lima' }), 1)
    expect(report.timezone).toBe('America/Lima')
  })
})

describe('D8: el día de cada venta usa la zona del reporte', () => {
  it('makeReport agrupa byDay en la zona del rango', () => {
    const { makeReport } = jest.requireActual('./reconciliation')
    const sale = {
      stPId: 's1', pCodeRef: 'T-1', createdAt: '2026-12-31T23:30:00.000Z', payId: 'pay-1', paymentName: 'Efectivo',
      totalProductsPrice: '10000.00', discountAmount: '0.00', netTotal: '10000.00', valueDelivery: 0, tip: 0, change: 0,
      deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_MISSING',
      lines: [{ shoppingCartId: 'c1', idStore: 's', priceProduct: 10000, cantProducts: 1, free: false, products: { ProPrice: 10000, free: false, dataExtra: [] } }]
    }

    expect(makeReport([sale], { from: '2026-12-31', to: '2027-01-01', timezone: 'Europe/Madrid' }, 1).byDay.map((d: { key: string }) => d.key)).toEqual(['2027-01-01'])
    expect(makeReport([sale], { from: '2026-12-31', to: '2027-01-01' }, 1).byDay.map((d: { key: string }) => d.key)).toEqual(['2026-12-31'])
  })
})
