import { bogotaDate } from '../domain/third-party'

describe('bogotaDate', () => {
  it('devuelve YYYY-MM-DD en la zona de Bogotá (UTC-5)', () => {
    expect(bogotaDate(new Date('2026-12-12T15:00:00Z'))).toBe('2026-12-12')
    // 03:00 UTC = 22:00 del día anterior en Bogotá.
    expect(bogotaDate(new Date('2026-12-13T03:00:00Z'))).toBe('2026-12-12')
  })

  it('no depende del formato que el ICU del runtime da a format()', () => {
    // `format` es un getter en Intl.DateTimeFormat.prototype; simula un ICU que formatea como M/D/YYYY.
    const spy = jest.spyOn(Intl.DateTimeFormat.prototype as unknown as { format: string }, 'format', 'get').mockReturnValue((() => '12/12/2026') as unknown as string)

    try {
      expect(bogotaDate(new Date('2026-12-12T15:00:00Z'))).toBe('2026-12-12')
    } finally {
      spy.mockRestore()
    }
  })
})
