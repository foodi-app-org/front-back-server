import {
  createBucketKeyResolver,
  enumerateBuckets,
  getBucketKey,
  getBucketStatus,
  getPeriodRange,
  getPreviousPeriodRange,
  isValidTimezone,
  PeriodRangeError,
  resolveGranularity,
  toStoredUtcFormat
} from './period-range.utils'

const BOGOTA = 'America/Bogota' // UTC-5, no DST
const NY = 'America/New_York' // has DST

describe('period-range.utils', () => {
  describe('isValidTimezone', () => {
    it('accepts valid IANA zones', () => {
      expect(isValidTimezone(BOGOTA)).toBe(true)
      expect(isValidTimezone('UTC')).toBe(true)
    })
    it('rejects invalid zones and empty input', () => {
      expect(isValidTimezone('Not/AZone')).toBe(false)
      expect(isValidTimezone('')).toBe(false)
      // @ts-expect-error testing wrong type
      expect(isValidTimezone(null)).toBe(false)
    })
  })

  describe('getPeriodRange - day', () => {
    it('converts a Bogota day to UTC [00:00, next 00:00) shifted +5h', () => {
      const range = getPeriodRange({ preset: 'day', referenceDate: '2026-02-15', timezone: BOGOTA })

      // Bogota midnight 2026-02-15 == 2026-02-15T05:00:00Z
      expect(range.startAt).toBe('2026-02-15T05:00:00.000Z')
      expect(range.endAt).toBe('2026-02-16T05:00:00.000Z')
    })

    it('does not use 23:59:59.999 (end is exclusive next midnight)', () => {
      const range = getPeriodRange({ preset: 'day', referenceDate: '2026-02-15', timezone: BOGOTA })

      expect(range.endAt.endsWith('05:00:00.000Z')).toBe(true)
    })
  })

  describe('getPeriodRange - 15-days', () => {
    it('includes the selected day plus the 14 previous calendar days', () => {
      const range = getPeriodRange({ preset: '15-days', referenceDate: '2026-01-15', timezone: BOGOTA })

      // start = Jan 1 local -> 2026-01-01T05:00Z ; end exclusive = Jan 16 local
      expect(range.startAt).toBe('2026-01-01T05:00:00.000Z')
      expect(range.endAt).toBe('2026-01-16T05:00:00.000Z')
    })
  })

  describe('getPeriodRange - month', () => {
    it('spans the full calendar month, end exclusive', () => {
      const range = getPeriodRange({ preset: 'month', referenceDate: '2026-02-20', timezone: BOGOTA })

      expect(range.startAt).toBe('2026-02-01T05:00:00.000Z')
      expect(range.endAt).toBe('2026-03-01T05:00:00.000Z')
    })

    it('handles February in a leap year (2024)', () => {
      const range = getPeriodRange({ preset: 'month', referenceDate: '2024-02-10', timezone: BOGOTA })

      expect(range.startAt).toBe('2024-02-01T05:00:00.000Z')
      // March 1 local -> exclusive end confirms Feb had 29 days captured
      expect(range.endAt).toBe('2024-03-01T05:00:00.000Z')
    })

    it('reflects the month of the selected date when it differs', () => {
      const range = getPeriodRange({ preset: 'month', referenceDate: '2026-12-31', timezone: BOGOTA })

      expect(range.startAt).toBe('2026-12-01T05:00:00.000Z')
      expect(range.endAt).toBe('2027-01-01T05:00:00.000Z')
    })
  })

  describe('getPeriodRange - custom', () => {
    it('is inclusive from/to with exclusive end (single day)', () => {
      const range = getPeriodRange({ preset: 'custom', from: '2026-03-10', to: '2026-03-10', timezone: BOGOTA })

      expect(range.startAt).toBe('2026-03-10T05:00:00.000Z')
      expect(range.endAt).toBe('2026-03-11T05:00:00.000Z')
    })

    it('spans across months', () => {
      const range = getPeriodRange({ preset: 'custom', from: '2026-01-28', to: '2026-02-03', timezone: BOGOTA })

      expect(range.startAt).toBe('2026-01-28T05:00:00.000Z')
      expect(range.endAt).toBe('2026-02-04T05:00:00.000Z')
    })

    it('spans across years', () => {
      const range = getPeriodRange({ preset: 'custom', from: '2025-12-30', to: '2026-01-02', timezone: BOGOTA })

      expect(range.startAt).toBe('2025-12-30T05:00:00.000Z')
      expect(range.endAt).toBe('2026-01-03T05:00:00.000Z')
    })

    it('throws when end is before start', () => {
      expect(() =>
        getPeriodRange({ preset: 'custom', from: '2026-03-10', to: '2026-03-01', timezone: BOGOTA })
      ).toThrow(PeriodRangeError)
    })
  })

  describe('getPeriodRange - DST zone', () => {
    it('produces correct local-midnight boundaries across a DST change (NY March 2026)', () => {
      // DST starts 2026-03-08 in the US; local midnights still map to valid UTC.
      const range = getPeriodRange({ preset: 'custom', from: '2026-03-07', to: '2026-03-09', timezone: NY })

      // 2026-03-07 00:00 EST = 05:00Z ; end exclusive 2026-03-10 00:00 EDT = 04:00Z
      expect(range.startAt).toBe('2026-03-07T05:00:00.000Z')
      expect(range.endAt).toBe('2026-03-10T04:00:00.000Z')
    })
  })

  describe('getPeriodRange - errors', () => {
    it('throws on invalid timezone', () => {
      expect(() => getPeriodRange({ preset: 'day', timezone: 'X/Y' })).toThrow(PeriodRangeError)
    })
    it('throws on invalid referenceDate', () => {
      expect(() => getPeriodRange({ preset: 'day', referenceDate: 'not-a-date', timezone: BOGOTA })).toThrow(
        PeriodRangeError
      )
    })
    it('throws on unsupported preset', () => {
      // @ts-expect-error testing invalid preset
      expect(() => getPeriodRange({ preset: 'year', timezone: BOGOTA })).toThrow(PeriodRangeError)
    })
  })

  describe('getPreviousPeriodRange', () => {
    it('returns a contiguous, equal-duration window ending at current start', () => {
      const current = getPeriodRange({ preset: 'day', referenceDate: '2026-02-15', timezone: BOGOTA })
      const previous = getPreviousPeriodRange(current)

      expect(previous.endAt).toBe(current.startAt)
      expect(previous.startAt).toBe('2026-02-14T05:00:00.000Z')
    })

    it('compares whole calendar months with the calendar months before them', () => {
      const december = getPeriodRange({ preset: 'month', referenceDate: '2026-12-10', timezone: BOGOTA })

      // December (31 days) against November (30 days), not against Oct 31 – Nov 30.
      expect(getPreviousPeriodRange(december, BOGOTA)).toEqual({
        startAt: '2026-11-01T05:00:00.000Z',
        endAt: '2026-12-01T05:00:00.000Z'
      })
      const year = getPeriodRange({ preset: 'custom', from: '2026-01-01', to: '2026-12-31', timezone: BOGOTA })

      expect(getPreviousPeriodRange(year, BOGOTA)).toEqual({
        startAt: '2025-01-01T05:00:00.000Z',
        endAt: '2026-01-01T05:00:00.000Z'
      })
      // March after a leap-year February.
      const march = getPeriodRange({ preset: 'month', referenceDate: '2028-03-15', timezone: BOGOTA })

      expect(getPreviousPeriodRange(march, BOGOTA).startAt).toBe('2028-02-01T05:00:00.000Z')
    })

    it('keeps the equal-duration rule for ranges that are not whole months', () => {
      const days = getPeriodRange({ preset: '15-days', referenceDate: '2026-02-15', timezone: BOGOTA })
      const previous = getPreviousPeriodRange(days, BOGOTA)

      expect(previous.endAt).toBe(days.startAt)
      expect(Date.parse(previous.endAt) - Date.parse(previous.startAt)).toBe(Date.parse(days.endAt) - Date.parse(days.startAt))
      // Month boundaries are read in the business timezone, not in UTC.
      const utcMonth = { startAt: '2026-12-01T00:00:00.000Z', endAt: '2027-01-01T00:00:00.000Z' }

      expect(getPreviousPeriodRange(utcMonth, BOGOTA).startAt).toBe('2026-10-31T00:00:00.000Z')
    })

    it('mirrors month duration correctly', () => {
      const current = getPeriodRange({ preset: 'month', referenceDate: '2026-03-10', timezone: BOGOTA })
      const previous = getPreviousPeriodRange(current)

      expect(previous.endAt).toBe(current.startAt)
    })
  })

  describe('resolveGranularity', () => {
    it('hour for a single day', () => {
      const r = getPeriodRange({ preset: 'day', referenceDate: '2026-02-15', timezone: BOGOTA })

      expect(resolveGranularity(r)).toBe('hour')
    })
    it('day for 15 days', () => {
      const r = getPeriodRange({ preset: '15-days', referenceDate: '2026-02-15', timezone: BOGOTA })

      expect(resolveGranularity(r)).toBe('day')
    })
    it('week for a long custom range', () => {
      const r = getPeriodRange({ preset: 'custom', from: '2026-01-01', to: '2026-04-01', timezone: BOGOTA })

      expect(resolveGranularity(r)).toBe('week')
    })
    it('month for a full year', () => {
      const r = getPeriodRange({ preset: 'custom', from: '2026-01-01', to: '2026-12-31', timezone: BOGOTA })

      expect(resolveGranularity(r)).toBe('month')
      expect(enumerateBuckets(r, 'month', BOGOTA)).toEqual([
        '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
        '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'
      ])
      // A sale at 23:30 local on Jan 31 belongs to January in the business timezone.
      expect(getBucketKey('2026-02-01T04:30:00.000Z', 'month', BOGOTA)).toBe('2026-01')
    })
    it('honours an explicit granularity only inside its range cap', () => {
      const month = getPeriodRange({ preset: 'month', referenceDate: '2026-03-10', timezone: BOGOTA })

      expect(resolveGranularity(month, 'week')).toBe('week')
      // 31 days by hour would be 744 buckets: falls back to the automatic rule.
      expect(resolveGranularity(month, 'hour')).toBe('day')
    })
  })

  describe('getBucketStatus', () => {
    const now = new Date('2026-02-15T20:30:00.000Z') // 15:30 in Bogota

    it('separates closed, open and future hours of the current day', () => {
      expect(getBucketStatus('2026-02-15T14:00', 'hour', BOGOTA, now)).toBe('closed')
      expect(getBucketStatus('2026-02-15T15:00', 'hour', BOGOTA, now)).toBe('open')
      expect(getBucketStatus('2026-02-15T16:00', 'hour', BOGOTA, now)).toBe('future')
    })
    it('classifies days and months in the business timezone', () => {
      expect(getBucketStatus('2026-02-14', 'day', BOGOTA, now)).toBe('closed')
      expect(getBucketStatus('2026-02-15', 'day', BOGOTA, now)).toBe('open')
      expect(getBucketStatus('2026-02-16', 'day', BOGOTA, now)).toBe('future')
      expect(getBucketStatus('2026-01', 'month', BOGOTA, now)).toBe('closed')
      expect(getBucketStatus('2026-02', 'month', BOGOTA, now)).toBe('open')
      expect(getBucketStatus('2026-03', 'month', BOGOTA, now)).toBe('future')
    })
    it('uses the business day, not the UTC day', () => {
      // 2026-02-16T02:00Z is still Feb 15 (21:00) in Bogota.
      expect(getBucketStatus('2026-02-16', 'day', BOGOTA, new Date('2026-02-16T02:00:00.000Z'))).toBe('future')
    })
  })

  describe('enumerateBuckets', () => {
    it('lists 15 day buckets for a 15-day range (inclusive of the last day)', () => {
      const range = getPeriodRange({ preset: '15-days', referenceDate: '2026-11-01', timezone: BOGOTA })
      const keys = enumerateBuckets(range, 'day', BOGOTA)

      expect(keys).toHaveLength(15)
      expect(keys[0]).toBe('2026-10-18')
      expect(keys[14]).toBe('2026-11-01')
    })

    it('lists 24 hour buckets for a single day', () => {
      const range = getPeriodRange({ preset: 'day', referenceDate: '2026-02-15', timezone: BOGOTA })
      const keys = enumerateBuckets(range, 'hour', BOGOTA)

      expect(keys).toHaveLength(24)
      expect(keys[0]).toBe('2026-02-15T00:00')
      expect(keys[23]).toBe('2026-02-15T23:00')
    })

    it('returns [] for an invalid range', () => {
      expect(enumerateBuckets({ startAt: 'nope', endAt: 'nope' }, 'day', BOGOTA)).toEqual([])
    })
  })

  describe('getBucketKey', () => {
    it('buckets a near-midnight UTC timestamp into the correct local day', () => {
      // 2026-02-16T04:30Z is still 2026-02-15 23:30 in Bogota (UTC-5)
      expect(getBucketKey('2026-02-16T04:30:00.000Z', 'day', BOGOTA)).toBe('2026-02-15')
    })
    it('buckets by hour in local time', () => {
      expect(getBucketKey('2026-02-16T05:30:00.000Z', 'hour', BOGOTA)).toBe('2026-02-16T00:00')
    })
    it('parses the stored DB format (space + +00:00 suffix)', () => {
      // Matches how the app persists createdAt in SQLite/Postgres.
      expect(getBucketKey('2026-10-03 21:10:15.988 +00:00', 'day', BOGOTA)).toBe('2026-10-03')
    })
    it('returns null for invalid input', () => {
      expect(getBucketKey('nope', 'day', BOGOTA)).toBeNull()
    })
  })

  describe('toStoredUtcFormat', () => {
    it('converts ISO UTC to the DB-comparable stored shape', () => {
      expect(toStoredUtcFormat('2026-10-03T05:00:00.000Z')).toBe('2026-10-03 05:00:00.000 +00:00')
    })
    it('round-trips so day filters match stored createdAt lexicographically', () => {
      const start = toStoredUtcFormat('2026-10-03T05:00:00.000Z')
      const end = toStoredUtcFormat('2026-10-04T05:00:00.000Z')
      const stored = '2026-10-03 21:10:15.988 +00:00'

      expect(stored >= start && stored < end).toBe(true)
    })
    it('returns the input unchanged when it is not a valid ISO string', () => {
      expect(toStoredUtcFormat('not-a-date')).toBe('not-a-date')
    })
  })
})

describe('createBucketKeyResolver', () => {
  it.each(['America/Bogota', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kathmandu', 'America/Santiago', 'America/Havana', 'America/Asuncion'])('da la misma clave que getBucketKey en cada franja del año (%s)', timezone => {
    for (const granularity of ['hour', 'day', 'week', 'month'] as const) {
      const keyOf = createBucketKeyResolver(granularity, timezone)
      const instants = Array.from({ length: 1500 }, (_, i) => Date.UTC(2024, 0, 1) + i * 6 * 3_600_000 + (i % 4) * 900_000)

      // Cambios de hora de 2024 en Nueva York y Lord Howe, franja por franja; y sin orden.
      for (const at of [Date.UTC(2024, 2, 10), Date.UTC(2024, 10, 3), Date.UTC(2024, 3, 6), Date.UTC(2024, 9, 5), Date.UTC(2024, 8, 7), Date.UTC(2024, 2, 9), Date.UTC(2023, 9, 1)]) for (let i = 0; i < 384; i++) instants.push(at + i * 900_000)
      const mismatches = instants.filter(ms => keyOf(ms) !== getBucketKey(new Date(ms), granularity, timezone))

      expect(mismatches).toEqual([])
    }
  })

  it('un instante inválido no tiene intervalo ni daña el siguiente', () => {
    const keyOf = createBucketKeyResolver('day', 'America/Bogota')

    expect(keyOf(Date.UTC(2026, 11, 28, 12))).toBe('2026-12-28')
    expect(keyOf(NaN)).toBeNull()
    expect(keyOf(Date.UTC(2026, 11, 28, 13))).toBe('2026-12-28')
  })
})
