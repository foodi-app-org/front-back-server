/** @jest-environment node */
const mockRollupProducts = jest.fn()
const mockExtras = jest.fn()
const mockRecipes = jest.fn()

jest.mock('../../../sales/infrastructure/persistence/sale-rollup', () => ({
  rollupSlots: jest.fn(async () => []),
  rollupCategories: jest.fn(async () => []),
  rollupProducts: (...args: unknown[]) => mockRollupProducts(...args)
}))
jest.mock('../../../status_order/infrastructure/persistence/sale-history.views', () => ({
  salePartitionKeys: jest.fn(async () => ['2026q4']),
  perPartitionSql: jest.fn(async (_port: unknown, keys: string[], build: (p: Record<string, string>) => string) =>
    keys.map(key => build({ key, index: 'sale_index', line: 'sale_lines' })).join(' UNION ALL '))
}))
jest.mock('../../../inventory_valuation/infrastructure/persistence/create-sale-cost-store', () => ({ createSaleCostStore: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    ProductExtra: { schema: () => ({ findAll: (...args: unknown[]) => mockExtras(...args) }) },
    ProductRecipe: { schema: () => ({ findAll: (...args: unknown[]) => mockRecipes(...args) }) }
  }
}))
jest.mock('@modules/stock/infrastructure/stock-history-source', () => ({ sequelizeStockHistoryProbe: jest.fn(), tableHasColumns: jest.fn(async () => true) }))
jest.mock('@modules/partitioning/main/partition-catalog', () => ({
  partitionRegistry: { find: jest.fn(async () => ({})) }, partitionRouter: { forKey: jest.fn(async () => '"cost_2026q4"') }
}))
jest.mock('@shared/infrastructure/persistence/partitioning', () => ({ sequelizeSqlPort: jest.fn() }))
jest.mock('../../../inventory_valuation/infrastructure/persistence/sale-cost-line.partition', () => ({ SALE_COST_LINE: 'sale_cost_line' }))

import { computeProfitability, type ProfitabilityDeps } from './profitability-reader'

const RANGE = { startAt: '2026-12-01T05:00:00.000Z', endAt: '2026-12-21T05:00:00.000Z' }

describe('computeProfitability', () => {
  const query = jest.fn()
  const unitTotals = jest.fn()
  const deps = (): ProfitabilityDeps => ({
    storeId: 'st-1',
    tenant: 'tenant',
    sequelize: { query } as never,
    port: { query: jest.fn(), table: (name: string) => name },
    concludedStatusIds: async () => ['s4'],
    table: (name: string) => name,
    namesOf: async () => new Map(),
    store: { unitTotals, categoryTotals: jest.fn(async () => []) } as never,
    targetMarginPct: async () => null
  })

  beforeEach(() => {
    jest.clearAllMocks()
    // Café (2 vendidas, costo 1.000) y Agua (3 vendidas sin línea de costo). El complemento x1 ya no está en el catálogo.
    mockRollupProducts.mockResolvedValue([
      { productId: 'cafe', netMinor: 4_000n, units: 2 },
      { productId: 'agua', netMinor: 3_000n, units: 3 }
    ])
    unitTotals.mockResolvedValue([
      { unitType: 'PRODUCT', unitId: 'cafe', kind: 'SALE', qty: 2, costMinor: 1_000n, unknownQty: 0 },
      { unitType: 'EXTRA', unitId: 'x1', kind: 'SALE', qty: 1, costMinor: 200n, unknownQty: 0 }
    ])
    query.mockResolvedValue([])
    mockExtras.mockResolvedValue([])
    mockRecipes.mockResolvedValue([])
  })

  it('unidades vendidas sin línea de costo: costo desconocido, no costo cero', async () => {
    const result = await computeProfitability(deps(), RANGE, 'PRODUCT')
    const byKey = Object.fromEntries(result.rows.map(row => [row.key, row]))

    expect(byKey.agua).toMatchObject({ units: 3, revenueExTax: 3_000n, cost: null, profit: null, unknownCostUnits: 3, verdict: 'UNKNOWN', saleCost: null })
    expect(byKey.cafe).toMatchObject({ revenueExTax: 4_000n, cost: 1_000n, profit: 3_000n, verdict: 'PROFITABLE', saleUnits: 2, saleCost: 1_000n })
    expect(result).toMatchObject({ soldQty: 6, unknownQty: 3, unattributedQty: 1 })
  })

  it('con productId filtra ingreso, devoluciones y costo, y la fila coincide con la de la tabla completa', async () => {
    const full = await computeProfitability(deps(), RANGE, 'PRODUCT')

    mockRollupProducts.mockResolvedValue([{ productId: 'cafe', netMinor: 4_000n, units: 2 }])
    const one = await computeProfitability(deps(), RANGE, 'PRODUCT', 'cafe')

    expect(mockRollupProducts).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ productId: 'cafe' }))
    const [sql, options] = query.mock.calls[query.mock.calls.length - 1] as [string, { replacements: Record<string, unknown> }]

    expect(sql).toContain('AND l."productId" = :productId')
    expect(String(query.mock.calls[0][0])).not.toContain(':productId')
    expect(options.replacements.productId).toBe('cafe')
    expect(one.rows).toEqual([full.rows.find(row => row.key === 'cafe')].map(row => ({ ...row, profitSharePct: 100 })))
    // El complemento sin dueño podría ser de este producto: se avisa, sin contarlo en su costo.
    expect(one).toMatchObject({ unattributedQty: 1, soldQty: 2 })
  })

  it('el costo del complemento va a su producto dueño, que ya lleva su ingreso; vendido sin costo no se cuenta dos veces', async () => {
    mockRollupProducts.mockResolvedValue([{ productId: 'cafe', netMinor: 2_500_000n, units: 1 }, { productId: 'agua', netMinor: 3_000n, units: 3 }])
    mockExtras.mockResolvedValue([{ exPid: 'x1', pId: 'cafe' }])
    unitTotals.mockResolvedValue([
      { unitType: 'PRODUCT', unitId: 'cafe', kind: 'SALE', qty: 1, costMinor: 800_000n, unknownQty: 0 },
      { unitType: 'EXTRA', unitId: 'x1', kind: 'SALE', qty: 1, costMinor: 300_000n, unknownQty: 0 },
      { unitType: 'PRODUCT', unitId: 'agua', kind: 'SALE', qty: 3, costMinor: 0n, unknownQty: 3 }
    ])
    const result = await computeProfitability(deps(), RANGE, 'PRODUCT')

    expect(mockExtras).toHaveBeenCalledWith(expect.objectContaining({ attributes: ['exPid', 'pId'], where: { exPid: ['x1'] } }))
    expect(result.rows.find(row => row.key === 'cafe')).toMatchObject({ cost: 1_100_000n, profit: 1_400_000n, marginPct: 56, saleCost: 800_000n })
    expect(result.rows.find(row => row.key === 'agua')).toMatchObject({ cost: null, unknownCostUnits: 3 })
    expect(result).toMatchObject({ unattributedQty: 0, soldQty: 5, unknownQty: 3 })
  })

  it('un producto solo con costo, sin venta ni devolución en el periodo, no es una fila', async () => {
    unitTotals.mockResolvedValue([{ unitType: 'PRODUCT', unitId: 'viejo', kind: 'SALE', qty: 1, costMinor: 900n, unknownQty: 0 }])
    const result = await computeProfitability(deps(), RANGE, 'PRODUCT')

    expect(result.rows.map(row => row.key)).toEqual(['cafe', 'agua'])
  })

  it('por categoría: vender más unidades de las costeadas deja el costo incompleto, aunque los complementos sumen unidades', async () => {
    const { rollupCategories } = jest.requireMock('../../../sales/infrastructure/persistence/sale-rollup')

    rollupCategories.mockResolvedValueOnce([{ categoryId: 'bebidas', netMinor: 9_000n, units: 5 }])
    const base = deps()

    ;(base.store as unknown as { categoryTotals: jest.Mock }).categoryTotals.mockResolvedValue([{ categoryId: 'bebidas', kind: 'SALE', qty: 6, costMinor: 1_000n, unknownQty: 0, extraQty: 4 }])
    const { rows } = await computeProfitability(base, RANGE, 'CATEGORY')

    expect(rows).toEqual([expect.objectContaining({ key: 'bebidas', cost: null, profit: null, unknownCostUnits: 3 })])
  })
})
