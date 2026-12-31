import { getCOTimestamp } from './logger.utils'

describe('getCOTimestamp', () => {
  it('expresa el instante en hora de Colombia, sin depender de la zona del equipo', () => {
    // 02:15 UTC del 20 = 21:15 del 19 en Bogotá.
    expect(getCOTimestamp(new Date('2026-12-20T02:15:24.377Z'))).toBe('2026-12-19T21:15:24.377-05:00')
  })

  it('la etiqueta corresponde al mismo instante', () => {
    const now = new Date('2026-03-31T12:00:00.000Z')

    expect(new Date(getCOTimestamp(now)).getTime()).toBe(now.getTime())
  })
})
