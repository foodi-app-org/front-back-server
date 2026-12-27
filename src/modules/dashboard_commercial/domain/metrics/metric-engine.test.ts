import { computeMetrics } from './metric-engine'
import {
 metricCatalog, MetricSelectionError, percentOf, resolveMetrics, unavailableMetrics
} from './metric-registry'
import type { MetricSources } from './metric-sources'
import { emptyCost, emptySales } from './metric-types'

const RANGE = { startAt: '2026-01-01T05:00:00.000Z', endAt: '2026-03-01T05:00:00.000Z' }
const PREVIOUS = { startAt: '2025-11-01T05:00:00.000Z', endAt: '2026-01-01T05:00:00.000Z' }
const buckets = (keys: string[]) => keys.map(bucket => ({ bucket, status: 'closed' as const }))
const spy = () => {
  const load = { sales: jest.fn(async () => new Map()), cost: jest.fn(async () => new Map()), purchases: jest.fn(async () => new Map()), writeOffs: jest.fn(async () => new Map()), delivery: jest.fn(async () => new Map()) }
  const sources = Object.fromEntries(Object.entries(load).map(([key, fn]) => [key, { load: fn }])) as unknown as MetricSources

  return { load, sources }
}
const run = async (ids: string[], sources: MetricSources) => await computeMetrics({
  definitions: resolveMetrics(ids), sources, granularity: 'month', timezone: 'America/Bogota',
  current: { range: RANGE, buckets: buckets(['2026-01', '2026-02']) }, previous: { range: PREVIOUS, buckets: buckets(['2025-11', '2025-12']) }
})

describe('registro y motor de métricas', () => {
  it('solo consulta las fuentes que requieren las métricas pedidas', async () => {
    const { load, sources } = spy()

    await run(['gross_sales', 'refunds'], sources)
    expect(load.sales).toHaveBeenCalledTimes(2) // periodo y anterior
    expect(load.cost).not.toHaveBeenCalled()
    expect(load.purchases).not.toHaveBeenCalled()
    expect(load.writeOffs).not.toHaveBeenCalled()
    const second = spy()

    await run(['purchases_gross', 'inventory_write_offs'], second.sources)
    expect(second.load.sales).not.toHaveBeenCalled()
    expect(second.load.cost).not.toHaveBeenCalled()
    expect(second.load.purchases).toHaveBeenCalledTimes(2)
    expect(second.load.writeOffs).toHaveBeenCalledTimes(2)
    const profit = spy()

    await run(['gross_margin'], profit.sources)
    expect([profit.load.sales.mock.calls.length, profit.load.cost.mock.calls.length, profit.load.purchases.mock.calls.length]).toEqual([2, 2, 0])
  })

  it('los porcentajes salen de acumulados: margen del periodo ≠ promedio de márgenes de los intervalos', async () => {
    const sales = new Map([['2026-01', { ...emptySales(), gross: 100000n }], ['2026-02', { ...emptySales(), gross: 900000n }]])
    const cost = new Map([['2026-01', { ...emptyCost(), saleQty: 1, saleCost: 50000n }], ['2026-02', { ...emptyCost(), saleQty: 1, saleCost: 810000n }]])
    const result = await run(['gross_margin', 'markup'], { sales: { load: async () => sales }, cost: { load: async () => cost }, delivery: { load: async () => new Map() } })

    // Enero 50 %, febrero 10 %: promedio 30 %; acumulado (1.000 − 860)/1.000 = 14 %.
    expect(result.points[0].map(value => value.value)).toEqual([50, 100])
    expect(result.points[1].map(value => value.value)).toEqual([10, 11.11])
    expect(result.totals[0]).toMatchObject({ id: 'gross_margin', value: 14 })
  })

  it('el domicilio del comercio entra en la utilidad y en el margen, no en el markup ni en el ingreso de productos', async () => {
    const sales = new Map([['2026-01', { ...emptySales(), gross: 100000n, orders: 2 }]])
    const cost = new Map([['2026-01', { ...emptyCost(), saleQty: 1, saleCost: 60000n }]])
    const result = await run(['revenue_ex_tax', 'delivery_income', 'gross_profit', 'gross_margin', 'markup', 'avg_profit_per_sale'],
      { sales: { load: async () => sales }, cost: { load: async () => cost }, delivery: { load: async () => new Map([['2026-01', 25000n]]) } })

    // 1.000 − 600 + 250 = 650; margen 650 ÷ 1.250 = 52 %; markup 400 ÷ 600.
    expect(result.totals.map(total => total.value)).toEqual([1000, 250, 650, 52, 66.67, 325])
  })

  it('costo desconocido => null (nunca 0); percentOf no divide por cero ni por negativos', () => {
    const cost = { ...emptyCost(), saleQty: 4, saleUnknownQty: 1, saleCost: 100n }
    const [netCogs, grossProfit, known] = resolveMetrics(['net_cogs', 'gross_profit', 'net_cogs_known'])

    expect(netCogs.compute({ cost })).toBeNull()
    expect(grossProfit.compute({ cost, sales: { ...emptySales(), gross: 1000n } })).toBeNull()
    expect(known.compute({ cost })).toBe(100n)
    expect(percentOf(1n, 0n)).toBeNull()
    expect(percentOf(1n, -5n)).toBeNull()
    expect(percentOf(1n, 3n)).toBe(33.33)
    expect(percentOf(2n, 3n)).toBe(66.67)
  })

  it('registro: ids únicos, catálogo sin las métricas no disponibles, rechazo con motivo y sin nombres engañosos', () => {
    const ids = metricCatalog().map(definition => definition.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const unavailable of unavailableMetrics()) {
      expect(ids).not.toContain(unavailable.id)
      expect(() => resolveMetrics([unavailable.id])).toThrow(MetricSelectionError)
    }
    expect(() => resolveMetrics(['x'])).toThrow(/desconocida/)
    expect(metricCatalog().every(definition => definition.label.length > 0 && definition.description.length > 0)).toBe(true)
    const text = metricCatalog().map(definition => `${definition.label} ${definition.description}`).join(' ').toLowerCase()

    expect(text).not.toMatch(/ebitda|utilidad neta de|margen operativo/)
    expect(resolveMetrics(['gross_sales', 'gross_sales', 'orders']).map(definition => definition.id)).toEqual(['gross_sales', 'orders'])
  })

  it('intervalos futuros no tienen cifra (null, no 0)', async () => {
    const result = await computeMetrics({
      definitions: resolveMetrics(['gross_sales']), sources: { sales: { load: async () => new Map() } }, granularity: 'month', timezone: 'America/Bogota',
      current: { range: RANGE, buckets: [{ bucket: '2026-01', status: 'closed' }, { bucket: '2026-02', status: 'future' }] }, previous: { range: PREVIOUS, buckets: buckets(['2025-12']) }
    })

    expect(result.points[0][0].value).toBe(0)
    expect(result.points[1][0].value).toBeNull()
  })
})
