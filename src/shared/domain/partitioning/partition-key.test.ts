import {
 isGranularity, isPartitionKey, nextPartitionKey, partitionKeyOf, partitionRange, partitionSuffix
} from './partition-key'

const at = (iso: string): Date => new Date(iso)

describe('claves de partición por período comercial', () => {
  it('sin granularidad todo cae en la partición única', () => {
    expect(partitionKeyOf(at('2027-03-31T23:00:00Z'), 'NONE')).toBe('ALL')
    expect(partitionRange('ALL')).toEqual({ start: null, end: null })
  })

  it.each([
    // America/Bogota es UTC−5: el trimestre cambia a las 05:00 UTC
    ['2027-04-01T04:59:59.999Z', '2027Q1', '2027H1', '2027'],
    ['2027-04-01T05:00:00.000Z', '2027Q2', '2027H1', '2027'],
    ['2027-07-01T04:59:59.999Z', '2027Q2', '2027H1', '2027'],
    ['2027-07-01T05:00:00.000Z', '2027Q3', '2027H2', '2027'],
    ['2028-01-01T04:59:59.999Z', '2027Q4', '2027H2', '2027'],
    ['2028-01-01T05:00:00.000Z', '2028Q1', '2028H1', '2028']
  ])('%s → %s / %s / %s', (iso, quarter, semester, year) => {
    expect(partitionKeyOf(at(iso), 'QUARTER')).toBe(quarter)
    expect(partitionKeyOf(at(iso), 'SEMESTER')).toBe(semester)
    expect(partitionKeyOf(at(iso), 'YEAR')).toBe(year)
  })

  it('el rango de una clave es semiabierto y contiene exactamente sus instantes', () => {
    const { start, end } = partitionRange('2027Q1')

    expect(start?.toISOString()).toBe('2027-01-01T05:00:00.000Z')
    expect(end?.toISOString()).toBe('2027-04-01T05:00:00.000Z')
    expect(partitionKeyOf(start as Date, 'QUARTER')).toBe('2027Q1')
    expect(partitionKeyOf(new Date((end as Date).getTime() - 1), 'QUARTER')).toBe('2027Q1')
    expect(partitionKeyOf(end as Date, 'QUARTER')).toBe('2027Q2')
    expect(partitionRange('2027H2').start?.toISOString()).toBe('2027-07-01T05:00:00.000Z')
    expect(partitionRange('2027').end?.toISOString()).toBe('2028-01-01T05:00:00.000Z')
  })

  it('los rangos consecutivos no dejan huecos ni se solapan', () => {
    let key = '2027Q1'

    for (let i = 0; i < 12; i++) {
      const next = nextPartitionKey(key)

      expect(partitionRange(next).start).toEqual(partitionRange(key).end)
      key = next
    }
    expect(key).toBe('2030Q1')
    expect(nextPartitionKey('2027H2')).toBe('2028H1')
    expect(nextPartitionKey('2027')).toBe('2028')
  })

  it('respeta otra zona horaria comercial', () => {
    expect(partitionKeyOf(at('2027-03-31T23:30:00Z'), 'QUARTER', 'Europe/Madrid')).toBe('2027Q2')
    expect(partitionKeyOf(at('2027-03-31T23:30:00Z'), 'QUARTER')).toBe('2027Q1')
  })

  it('valida claves y produce sufijos seguros para nombres de tabla', () => {
    expect(['ALL', '2027', '2027H1', '2027Q4'].every(isPartitionKey)).toBe(true)
    expect(['', 'all', '2027Q5', '2027H3', '27Q1', '2027Q1; DROP', '2027_q1', null].some(isPartitionKey)).toBe(false)
    expect(['ALL', '2027', '2027H1', '2027Q4'].map(partitionSuffix)).toEqual(['all', '2027', '2027_h1', '2027_q4'])
    expect(() => partitionSuffix('2027Q1"; DROP TABLE x; --')).toThrow('Clave de partición inválida')
    expect(() => partitionRange('2027Q9')).toThrow()
    expect(() => nextPartitionKey('ALL')).toThrow()
    expect(isGranularity('QUARTER')).toBe(true)
    expect(isGranularity('MONTH')).toBe(false)
    expect(() => partitionKeyOf(new Date('nope'), 'QUARTER')).toThrow()
  })
})
