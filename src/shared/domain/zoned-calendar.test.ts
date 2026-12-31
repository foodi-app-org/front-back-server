import { zonedMonthStartsMs,zoneOffsetMs } from './zoned-calendar'

describe('límites de mes en la zona del negocio', () => {
  it('Bogotá (UTC−5, sin horario de verano)', () => {
    const starts = zonedMonthStartsMs(2026, 'America/Bogota')

    expect(starts).toHaveLength(13)
    expect(new Date(starts[0]).toISOString()).toBe('2026-01-01T05:00:00.000Z')
    expect(new Date(starts[12]).toISOString()).toBe('2027-01-01T05:00:00.000Z')
  })

  it('zona con horario de verano y offset de 30/45 min', () => {
    expect(new Date(zonedMonthStartsMs(2026, 'America/New_York')[3]).toISOString()).toBe('2026-04-01T04:00:00.000Z')
    expect(new Date(zonedMonthStartsMs(2026, 'Asia/Kathmandu')[0]).toISOString()).toBe('2025-12-31T18:15:00.000Z')
    expect(zoneOffsetMs(Date.UTC(2026, 0, 1), 'Asia/Kolkata')).toBe(5.5 * 3600_000)
  })

  it('cada límite coincide con lo que Intl dice del mes local', () => {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', year: 'numeric', month: 'numeric' })

    zonedMonthStartsMs(2026, 'Europe/Madrid').slice(0, 12).forEach((start, month) => {
      expect(fmt.format(new Date(start))).toBe(`${month + 1}/2026`)
      expect(fmt.format(new Date(start - 1))).not.toBe(`${month + 1}/2026`)
    })
  })
})
