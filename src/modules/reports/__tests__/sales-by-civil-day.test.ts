import { groupSalesByCivilDay } from '../infrastructure/data/report-data.helpers'

describe('groupSalesByCivilDay (R3.01, RPT-5/RPT-6)', () => {
  it('a 23:30 Bogotá sale on 31-dec stays on 2026-12-31, not on 2027-01-01 (UTC)', () => {
    const rows = groupSalesByCivilDay(
      [
        // 31-dic 23:30 Bogotá = 2027-01-01 04:30 UTC (shape stored by SQLite).
        { at: '2027-01-01 04:30:00.000 +00:00', orders: 1, saleMinor: 5000000, refundMinor: 0 },
        // 31-dic 21:00 Bogotá (ISO text).
        { at: '2027-01-01T02:00:00.000Z', orders: 1, saleMinor: '1071050', refundMinor: 0 },
        // 1-ene 00:30 Bogotá (Date from Postgres).
        { at: new Date('2027-01-01T05:30:00.000Z'), orders: 1, saleMinor: 100000, refundMinor: 0 }
      ],
      'America/Bogota'
    )

    expect(rows).toEqual([
      { day: '2026-12-31', orders: 2, refunds: 0, total: 60710.5 },
      { day: '2027-01-01', orders: 1, refunds: 0, total: 1000 }
    ])
  })

  it('the same instants bucket by UTC day when the business timezone is UTC', () => {
    const rows = groupSalesByCivilDay([{ at: '2027-01-01T04:30:00.000Z', orders: 1, saleMinor: 100, refundMinor: 0 }], 'UTC')

    expect(rows).toEqual([{ day: '2027-01-01', orders: 1, refunds: 0, total: 1 }])
  })
})
