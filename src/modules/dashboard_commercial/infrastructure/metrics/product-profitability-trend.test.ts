/** @jest-environment node */
const mockCompute = jest.fn()

jest.mock('./profitability-reader', () => ({ computeProfitability: (...args: unknown[]) => mockCompute(...args) }))
jest.mock('../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store', () => ({ createSaleCostStore: jest.fn(() => ({ store: 'shared' })) }))

import {
 lastZonedMonths, readProductProfitabilityTrend, readUnprofitableProducts, sharedProfitabilityDeps
} from './product-profitability-trend'
import type { ProfitabilityDeps } from './profitability-reader'

const row = (key: string, values: Record<string, unknown>) => ({
  key, units: 2, revenueExTax: 4_000n, cost: 1_000n, profit: 3_000n, marginPct: 75, markupPct: 300, profitSharePct: 100,
  unknownCostUnits: 0, saleUnits: 2, saleCost: 1_000n, belowCost: false, verdict: 'PROFITABLE', ...values
})
const namesOf = jest.fn()
const concludedStatusIds = jest.fn(async () => ['s4'])
const targetMarginPct = jest.fn(async () => 30)
const deps = { storeId: 'st-1', namesOf, concludedStatusIds, targetMarginPct } as unknown as ProfitabilityDeps

describe('lastZonedMonths', () => {
  it('meses civiles de la zona del comercio, el más antiguo primero, cruzando el año', () => {
    // 2026-02-01 01:00 UTC = 2026-01-31 20:00 en Bogotá: el mes en curso todavía es enero.
    const months = lastZonedMonths(new Date('2026-02-01T01:00:00.000Z'), 3, 'America/Bogota')

    expect(months).toEqual([
      { month: '2025-11', startAt: '2025-11-01T05:00:00.000Z', endAt: '2025-12-01T05:00:00.000Z' },
      { month: '2025-12', startAt: '2025-12-01T05:00:00.000Z', endAt: '2026-01-01T05:00:00.000Z' },
      { month: '2026-01', startAt: '2026-01-01T05:00:00.000Z', endAt: '2026-02-01T05:00:00.000Z' }
    ])
  })
})

describe('readProductProfitabilityTrend', () => {
  beforeEach(() => jest.clearAllMocks())

  it('una computación del motor por mes filtrada por el producto; sin fila o sin datos → null, nunca cero', async () => {
    const months = lastZonedMonths(new Date('2026-12-15T12:00:00.000Z'), 3, 'America/Bogota')

    mockCompute
      .mockResolvedValueOnce({ rows: [], salesTaxMinor: 0n })
      .mockResolvedValueOnce({ rows: [row('cafe', { revenueExTax: null, profit: null, marginPct: null, verdict: 'UNKNOWN' })], salesTaxMinor: 1_900n })
      .mockResolvedValueOnce({ rows: [row('cafe', { revenueExTax: 4_050n, cost: 3_900n, profit: 150n, marginPct: 3.7, verdict: 'LOW_MARGIN' })], salesTaxMinor: 0n })

    const trend = await readProductProfitabilityTrend(deps, 'cafe', months)

    expect(mockCompute).toHaveBeenCalledTimes(3)
    expect(mockCompute).toHaveBeenNthCalledWith(1, expect.objectContaining({ storeId: 'st-1', store: { store: 'shared' } }), { startAt: '2026-10-01T05:00:00.000Z', endAt: '2026-11-01T05:00:00.000Z' }, 'PRODUCT', 'cafe')
    expect(trend[0]).toEqual({ ...months[0], units: 0, revenueExTax: null, cost: null, profit: null, marginPct: null, verdict: 'UNKNOWN', taxedPeriod: false })
    expect(trend[1]).toMatchObject({ month: '2026-11', units: 2, revenueExTax: null, cost: 10, profit: null, marginPct: null, verdict: 'UNKNOWN', taxedPeriod: true })
    expect(trend[2]).toMatchObject({ month: '2026-12', revenueExTax: 40.5, cost: 39, profit: 1.5, marginPct: 3.7, verdict: 'LOW_MARGIN', taxedPeriod: false })
  })

  it('a lo sumo 3 meses a la vez y una sola lectura de estados y margen objetivo para todos', async () => {
    let inFlight = 0
    let peak = 0

    mockCompute.mockImplementation(async (shared: ProfitabilityDeps) => {
      inFlight++; peak = Math.max(peak, inFlight)
      await shared.concludedStatusIds()
      await shared.targetMarginPct?.()
      await new Promise(resolve => setTimeout(resolve, 1))
      inFlight--

      return { rows: [], salesTaxMinor: 0n }
    })

    const trend = await readProductProfitabilityTrend(deps, 'cafe', lastZonedMonths(new Date('2026-12-15T12:00:00.000Z'), 7, 'America/Bogota'))

    expect(trend.map(point => point.month)).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(peak).toBe(3)
    expect(concludedStatusIds).toHaveBeenCalledTimes(1)
    expect(targetMarginPct).toHaveBeenCalledTimes(1)
  })

  it('sharedProfitabilityDeps conserva un puerto de costo ya dado', async () => {
    const own = { unitTotals: jest.fn() }

    expect(sharedProfitabilityDeps({ ...deps, store: own } as unknown as ProfitabilityDeps).store).toBe(own)
  })
})

describe('readUnprofitableProducts', () => {
  beforeEach(() => jest.clearAllMocks())

  it('solo veredictos no rentables, de mayor a menor pérdida, con nombres y total antes del límite', async () => {
    mockCompute.mockResolvedValue({
      rows: [
        row('ok', {}),
        row('unknown', { profit: null, marginPct: null, verdict: 'UNKNOWN' }),
        row('low', { profit: 100n, marginPct: 5, verdict: 'LOW_MARGIN' }),
        row('even', { profit: 0n, marginPct: 0, verdict: 'BREAK_EVEN' }),
        row('loss', { profit: -2_550n, marginPct: -25.5, verdict: 'LOSS' }),
        row('', { profit: -9_000n, marginPct: -90, verdict: 'LOSS' }),
        row('refund-only', { profit: null, marginPct: null, verdict: 'UNKNOWN', saleUnits: 0 })
      ],
      salesTaxMinor: 1_900n
    })
    namesOf.mockResolvedValue(new Map([['loss', 'Pan'], ['even', 'Té']]))

    const result = await readUnprofitableProducts(deps, { startAt: 'a', endAt: 'b' }, 2)

    expect(mockCompute).toHaveBeenCalledWith(deps, { startAt: 'a', endAt: 'b' }, 'PRODUCT')
    expect(namesOf).toHaveBeenCalledWith('PRODUCT', ['loss', 'even'])
    expect(result).toEqual({
      total: 3,
      unknown: 1,
      taxedPeriod: true,
      items: [
        { id: 'loss', name: 'Pan', verdict: 'LOSS', marginPct: -25.5, profit: -25.5 },
        { id: 'even', name: 'Té', verdict: 'BREAK_EVEN', marginPct: 0, profit: 0 }
      ]
    })
  })
})
