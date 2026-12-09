import { dateTimeScalar } from './date-time.scalar'

describe('dateTimeScalar', () => {
  it('acepta su propio formato de salida (round-trip)', () => {
    const original = new Date('2026-12-07T01:09:39.423Z')
    const serialized = dateTimeScalar.serialize(original) as string

    expect(serialized).toBe('2026-12-06 20:09:39.423 -0500')
    expect((dateTimeScalar.parseValue(serialized) as Date).getTime()).toBe(original.getTime())
  })

  it('sigue aceptando ISO 8601', () => {
    expect((dateTimeScalar.parseValue('2026-12-07T01:09:39.423Z') as Date).toISOString())
      .toBe('2026-12-07T01:09:39.423Z')
  })

  it('rechaza texto inválido', () => {
    expect(() => dateTimeScalar.parseValue('no-es-fecha')).toThrow(TypeError)
  })
})
