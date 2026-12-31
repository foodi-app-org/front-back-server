import { DashboardFilterError, normalizeDashboardFilter } from './filters.validator'

describe('normalizeDashboardFilter', () => {
  it('defaults to today/day in America/Bogota when no input is provided', () => {
    const filter = normalizeDashboardFilter(null)

    expect(filter.timezone).toBe('America/Bogota')
    expect(filter.startAt < filter.endAt).toBe(true)
    expect(filter.page).toBe(1)
    expect(filter.pageSize).toBe(10)
    expect(filter.sortBy).toBe('createdAt')
    expect(filter.sortDirection).toBe('DESC')
  })

  it('resolves a month range', () => {
    const filter = normalizeDashboardFilter({ preset: 'month', referenceDate: '2026-02-15' })

    expect(filter.startAt).toBe('2026-02-01T05:00:00.000Z')
    expect(filter.endAt).toBe('2026-03-01T05:00:00.000Z')
  })

  it('caps pageSize at 100', () => {
    const filter = normalizeDashboardFilter({ pageSize: 5000 })

    expect(filter.pageSize).toBe(100)
  })

  it('trims and drops empty category ids', () => {
    const filter = normalizeDashboardFilter({ categoryIds: [' a ', '', null, 'b'] })

    expect(filter.categoryIds).toEqual(['a', 'b'])
  })

  it('rejects an invalid preset', () => {
    expect(() => normalizeDashboardFilter({ preset: 'decade' })).toThrow(DashboardFilterError)
  })

  it('rejects an invalid timezone', () => {
    expect(() => normalizeDashboardFilter({ timezone: 'Mars/Phobos' })).toThrow(DashboardFilterError)
  })

  it('rejects a sortBy outside the allowlist', () => {
    expect(() => normalizeDashboardFilter({ sortBy: 'DROP TABLE' })).toThrow(DashboardFilterError)
  })

  it('rejects a non-positive page', () => {
    expect(() => normalizeDashboardFilter({ page: 0 })).toThrow(DashboardFilterError)
  })

  it('rejects an inverted custom range', () => {
    expect(() =>
      normalizeDashboardFilter({ preset: 'custom', from: '2026-03-10', to: '2026-03-01' })
    ).toThrow(DashboardFilterError)
  })

  it('rejects an over-long search string', () => {
    expect(() => normalizeDashboardFilter({ search: 'x'.repeat(200) })).toThrow(DashboardFilterError)
  })
})

describe('D8: zona del comercio en el dashboard', () => {
  it('la zona del comercio manda sobre la del cliente; sin ella, la del cliente; sin ninguna, Bogotá', () => {
    const custom = { preset: 'custom', from: '2026-12-31', to: '2026-12-31' } as const
    const madrid = normalizeDashboardFilter({ ...custom, timezone: 'America/Lima' }, 'Europe/Madrid')

    expect(madrid.timezone).toBe('Europe/Madrid')
    expect(madrid.startAt).toBe('2026-12-30T23:00:00.000Z')
    expect(normalizeDashboardFilter({ ...custom, timezone: 'America/Lima' }, null).timezone).toBe('America/Lima')
    const bogota = normalizeDashboardFilter(custom)

    expect(bogota.timezone).toBe('America/Bogota')
    expect(bogota.startAt).toBe('2026-12-31T05:00:00.000Z')
  })

  it('granularidad: acepta las admitidas, ignora auto y rechaza valores desconocidos', () => {
    expect(normalizeDashboardFilter({ granularity: 'month' }).granularity).toBe('month')
    expect(normalizeDashboardFilter({ granularity: ' Week ' }).granularity).toBe('week')
    expect(normalizeDashboardFilter({ granularity: 'auto' }).granularity).toBeUndefined()
    expect(normalizeDashboardFilter({}).granularity).toBeUndefined()
    expect(() => normalizeDashboardFilter({ granularity: 'minute' })).toThrow(DashboardFilterError)
  })

  it('pedidos recientes: statusStates sin duplicados y en rango; cursor acotado', () => {
    expect(normalizeDashboardFilter({ statusStates: [5, 2, 2] }).statusStates).toEqual([2, 5])
    expect(normalizeDashboardFilter({ statusStates: [] }).statusStates).toBeUndefined()
    expect(normalizeDashboardFilter({}).statusStates).toBeUndefined()
    expect(() => normalizeDashboardFilter({ statusStates: [6] })).toThrow(DashboardFilterError)
    expect(() => normalizeDashboardFilter({ statusStates: [1.5] })).toThrow(DashboardFilterError)
    expect(normalizeDashboardFilter({ after: ' abc ' }).after).toBe('abc')
    expect(() => normalizeDashboardFilter({ after: 'x'.repeat(201) })).toThrow(DashboardFilterError)
  })
})
