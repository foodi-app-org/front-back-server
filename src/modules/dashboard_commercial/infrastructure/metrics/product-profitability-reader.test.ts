/** @jest-environment node */
const mockCompute = jest.fn()
const mockProduct = jest.fn()
const mockLayer = jest.fn()

jest.mock('./profitability-reader', () => ({
  ...jest.requireActual('./profitability-reader'),
  computeProfitability: (...args: unknown[]) => mockCompute(...args)
}))
jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => null) }))
jest.mock('@modules/taxes/infrastructure/load-category-taxes', () => ({ loadCategoryTaxes: jest.fn(async () => new Map()) }))
jest.mock('@modules/taxes/domain/resolve-line-tax', () => ({ resolveLineTax: jest.fn(() => null) }))
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    Product: { schema: () => ({ findOne: (...args: unknown[]) => mockProduct(...args) }) },
    InventoryCostLayer: { schema: () => ({ findOne: (...args: unknown[]) => mockLayer(...args) }) },
    SupplierProduct: { schema: () => ({ findAll: jest.fn(async () => []) }) },
    ThirdParty: { schema: () => ({ findOne: jest.fn(async () => null) }) }
  }
}))

import { readProductProfitability } from './product-profitability-reader'
import type { ProfitabilityDeps } from './profitability-reader'

const RANGE = { startAt: '2026-12-01T05:00:00.000Z', endAt: '2026-12-21T05:00:00.000Z' }
const deps = { storeId: 'st-1', tenant: 'tenant' } as unknown as ProfitabilityDeps
const product = (manageStock: unknown) => ({ pId: 'agua', pName: 'Agua', ProPrice: '30.00', taxCode: null, priceIncludesTax: true, vat: null, carProId: null, manageStock })

describe('readProductProfitability: control de existencias', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // Capa de costo vigente (10,00 por unidad) y 3 ventas sin línea de costo en el periodo.
    mockLayer.mockResolvedValue({ qtyOnHand: '5', valueMinor: '5000', costSource: 'RECEIPT' })
    mockCompute.mockResolvedValue({
      rows: [{ key: 'agua', units: 3, revenueExTax: 9_000n, cost: null, profit: null, marginPct: null, markupPct: null, profitSharePct: null, unknownCostUnits: 3, saleUnits: 3, saleCost: null, belowCost: false, verdict: 'UNKNOWN' }],
      salesTaxMinor: 0n, unattributedQty: 0, soldQty: 3, unknownQty: 3, targetMarginPct: null
    })
  })

  it('sin control de existencias: motivo STOCK_NOT_TRACKED y el costo no sale de la capa ni del historial', async () => {
    mockProduct.mockResolvedValue(product(false))
    const view = await readProductProfitability(deps, 'agua', RANGE)

    expect(view?.reasons.map(reason => reason.code)).toContain('STOCK_NOT_TRACKED')
    expect(view?.unit.costSource).not.toBe('AVERAGE')
    expect(view?.unit.costSource).not.toBe('SALES_HISTORY')
    expect(view?.unit.cost).toBeNull()
  })

  it('gestionado (null = gestionado): usa el costo promedio de la capa', async () => {
    mockProduct.mockResolvedValue(product(null))
    const view = await readProductProfitability(deps, 'agua', RANGE)

    expect(view?.reasons.map(reason => reason.code)).not.toContain('STOCK_NOT_TRACKED')
    expect(view?.unit).toMatchObject({ costSource: 'AVERAGE', cost: 10, price: 30, profit: 20 })
  })

  it('avisa cuando hay costo de complementos sin dueño en el catálogo, y solo entonces', async () => {
    mockProduct.mockResolvedValue({ ...product(null), priceIncludesTax: 1 })
    const codes = async () => (await readProductProfitability(deps, 'agua', RANGE))?.reasons.map(reason => reason.code)

    expect(await codes()).not.toContain('EXTRAS_COST_UNATTRIBUTED')
    mockCompute.mockResolvedValue({ ...await mockCompute(), unattributedQty: 2 })
    expect(await codes()).toContain('EXTRAS_COST_UNATTRIBUTED')
  })
})
