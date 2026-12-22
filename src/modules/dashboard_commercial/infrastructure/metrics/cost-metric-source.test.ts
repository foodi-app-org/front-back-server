import type { BucketAssigner } from '../../domain/metrics/metric-sources'
import { createCostMetricSource } from './cost-metric-source'

jest.mock('../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store', () => ({ createSaleCostStore: jest.fn() }))

describe('createCostMetricSource', () => {
  const buckets = { keyOfInstant: () => 'dia' } as unknown as BucketAssigner
  const range = { startAt: '2026-12-01T05:00:00.000Z', endAt: '2026-12-02T05:00:00.000Z' }
  const line = (slot: number, qty: number, unknownQty = 0) => ({ slot, kind: 'SALE' as const, qty, costMinor: 1_000n, unknownQty })

  it('lo vendido sin línea de costo es costo desconocido, franja por franja', async () => {
    // Franja 1: 5 vendidas, 2 costeadas. Franja 2: 1 plato con 3 insumos: sus insumos no tapan el faltante de la franja 1.
    const source = createCostMetricSource('st-1', () => [{ slot: 1, units: 5 }, { slot: 2, units: 1 }], { slotTotals: async () => [line(1, 2), line(2, 3)] } as never)

    expect((await source.load(range, buckets)).get('dia')).toMatchObject({ saleQty: 8, saleUnknownQty: 3, saleCost: 2_000n })
  })

  it('una línea con costo desconocido no se cuenta dos veces', async () => {
    const source = createCostMetricSource('st-1', () => [{ slot: 1, units: 4 }], { slotTotals: async () => [line(1, 4, 4)] } as never)

    expect((await source.load(range, buckets)).get('dia')).toMatchObject({ saleQty: 4, saleUnknownQty: 4 })
  })
})
