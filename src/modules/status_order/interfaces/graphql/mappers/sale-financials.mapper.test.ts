/** @jest-environment node */
import { computePersistedSaleTotals } from 'exact-cart-totals'
import { mapSaleFinancials } from './sale-financials.mapper'

describe('mapSaleFinancials: venta sin taxEngineVersion', () => {
  it('H11: vat=19 en ProductSold nunca se muestra como impuesto en el detalle', () => {
    const header = { totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, valueDelivery: 0, tip: 0 }
    const lines = [{ cantProducts: 2, products: { ProPrice: 10000, vat: 19, discount: 0, dataExtra: [], dataOptional: [] } }]
    const financials = computePersistedSaleTotals(lines as never, header as never, { lang: 'es', includeLines: true })
    const view = mapSaleFinancials(financials, { ...header, taxEngineVersion: null } as never)
    expect(view.tax).toBeNull()
    expect(view.summary.filter(r => r.key === 'totalVat' || r.key === 'taxIncluded')).toEqual([])
    expect(view.calculated?.totalVat ?? 0).toBe(0)
    expect(view.calculated?.lines?.every(l => l.vatAmount === 0) ?? true).toBe(true)
    expect(view.payableTotal).toBe(20000)
  })
})

describe('mapSaleFinancials: tip/valueDelivery/change NUMERIC (D7)', () => {
  // Postgres devuelve NUMERIC como texto ("5000.50"); SQLite como número. La salida debe ser idéntica.
  const view = (amounts: { valueDelivery: unknown; tip: unknown; change: unknown }) => {
    const header = { totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, ...amounts }
    const lines = [{ cantProducts: 2, products: { ProPrice: 10000, discount: 0, dataExtra: [], dataOptional: [] } }]
    const financials = computePersistedSaleTotals(lines as never, header as never, { lang: 'es', includeLines: true })
    return mapSaleFinancials(financials, { ...header, taxEngineVersion: null } as never)
  }

  it('texto de Postgres y número de SQLite producen el mismo formato', () => {
    const pg = view({ valueDelivery: '3000.00', tip: '5000.50', change: '1000.00' })
    const sqlite = view({ valueDelivery: 3000, tip: 5000.5, change: 1000 })
    expect(pg).toEqual(sqlite)
    expect(pg.exact).toMatchObject({ delivery: '3000.00', tip: '5000.50', change: '1000.00', payableTotal: '28000.50' })
    expect(pg.persisted).toMatchObject({ delivery: '3000.00', tip: '5000.50', change: '1000.00' })
    expect([pg.delivery, pg.tip, pg.change, pg.payableTotal]).toEqual([3000, 5000.5, 1000, 28000.5])
  })
})
