import { bogotaDateTime } from '@modules/reports/infrastructure/data/report-data.service'

describe('bogotaDateTime (detalle de impuestos por tarifa)', () => {
  it('muestra venta y devolución en hora legal de Colombia con un solo formato', () => {
    expect(bogotaDateTime(Date.parse('2026-12-20T03:07:33.146Z'))).toBe('2026-12-19 22:07:33')
    expect(bogotaDateTime(new Date('2026-12-20 03:11:23.366+00:00'.replace(' ', 'T').replace('+00:00', 'Z')).getTime())).toBe('2026-12-19 22:11:23')
  })

  it('el día civil cambia a medianoche de Bogotá, no a medianoche UTC', () => {
    expect(bogotaDateTime(Date.parse('2026-04-01T04:59:59.000Z'))).toBe('2026-03-31 23:59:59')
    expect(bogotaDateTime(Date.parse('2026-04-01T05:00:00.000Z'))).toBe('2026-04-01 00:00:00')
  })

  it('fecha ilegible → vacío, no "Invalid Date"', () => {
    expect(bogotaDateTime(Number.NaN)).toBe('')
  })
})
