/** @jest-environment node */
import {
 calculateDeliveryDistribution, computePersistedSaleTotals, type DeliveryMode
} from 'exact-cart-totals'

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

describe('mapSaleFinancials: tres escenarios de domicilio ($100.000 de mercancía, domicilio $5.000)', () => {
  const view = (mode: DeliveryMode, fee = '5000.00', cost: string | null = null) => {
    const d = calculateDeliveryDistribution(mode, fee, cost)
    const deliveryTerms = { mode, currency: 'COP' as const, policyVersion: 1, ...d }
    const header = { totalProductsPrice: 100000, netTotal: 100000, discountAmount: 0, valueDelivery: Number(d.posCharge), tip: 0, deliveryTerms }
    const lines = [{ shoppingCartId: 'line-1', cantProducts: 1, priceProduct: 100000, products: { ProPrice: 100000, discount: 0, dataExtra: [], dataOptional: [] } }]
    const financials = computePersistedSaleTotals(lines as never, header as never, { lang: 'es', includeLines: true })

    return mapSaleFinancials(financials, { ...header, taxEngineVersion: null } as never)
  }
  const row = (v: ReturnType<typeof view>, key: string) => v.summary.find(r => r.key === key)

  it('pago directo al proveedor: el POS recauda $100.000 y el cliente paga $105.000 en total', () => {
    const v = view('THIRD_PARTY_DIRECT')

    expect([v.valid, v.issues]).toEqual([true, []])
    expect(v.payableTotal).toBe(100000)
    expect(row(v, 'externalDeliveryPayment')).toMatchObject({ value: 5000, effect: 'INFO', exactValue: '5000.00' })
    expect(row(v, 'customerTotal')).toMatchObject({ value: 105000, effect: 'INFO', exactValue: '105000.00' })
    expect(row(v, 'delivery')).toBeUndefined()
    expect(row(v, 'thirdPartyPayable')).toBeUndefined()
  })

  it('domicilio propio: entra en el recaudo y no hay fila de domicilio externo', () => {
    const v = view('MERCHANT')

    expect(v.payableTotal).toBe(105000)
    expect(row(v, 'delivery')).toMatchObject({ value: 5000, effect: 'ADD' })
    expect(row(v, 'externalDeliveryPayment')).toBeUndefined()
    expect(row(v, 'customerTotal')).toBeUndefined()
  })

  it('recaudado para un tercero: entra en el recaudo y se informa como importe de terceros', () => {
    const v = view('THIRD_PARTY_COLLECTED')

    expect(v.payableTotal).toBe(105000)
    expect(row(v, 'thirdPartyPayable')).toMatchObject({ value: 5000, effect: 'INFO' })
    expect(row(v, 'externalDeliveryPayment')).toBeUndefined()
    expect(row(v, 'customerTotal')).toBeUndefined()
  })

  it('domicilio externo asumido por el comercio: no se cobra, el costo queda como fila interna', () => {
    const v = view('MERCHANT_SUBSIDIZED_EXTERNAL', '0.00', '6000.00')

    expect([v.valid, v.issues]).toEqual([true, []])
    expect(v.payableTotal).toBe(100000)
    expect(row(v, 'merchantDeliveryCost')).toMatchObject({ value: 6000, effect: 'INFO', exactValue: '6000.00' })
    expect(row(v, 'externalDeliveryPayment')).toBeUndefined()
    expect(row(v, 'delivery')).toBeUndefined()
  })

  it('subsidiado sin costo registrado: no inventa ninguna fila de costo', () => {
    expect(row(view('MERCHANT_SUBSIDIZED_EXTERNAL', '0.00', null), 'merchantDeliveryCost')).toBeUndefined()
  })

  it('MERCHANT_EXTERNAL: se cobra en el POS como el domicilio propio; el costo del comercio es interno', () => {
    const v = view('MERCHANT_EXTERNAL', '5000.00', '4000.00')

    expect([v.valid, v.payableTotal]).toEqual([true, 105000])
    expect(row(v, 'delivery')).toMatchObject({ value: 5000, effect: 'ADD' })
    expect(row(v, 'merchantDeliveryCost')).toMatchObject({ value: 4000, effect: 'INFO' })
    expect(row(v, 'externalDeliveryPayment')).toBeUndefined()
  })

  it('MERCHANT_SUBSIDIZED: no se cobra y el costo es interno', () => {
    const v = view('MERCHANT_SUBSIDIZED', '0.00', '6000.00')

    expect([v.valid, v.payableTotal]).toEqual([true, 100000])
    expect(row(v, 'merchantDeliveryCost')).toMatchObject({ value: 6000, effect: 'INFO' })
    expect(row(v, 'delivery')).toBeUndefined()
  })

  it('NONE (retiro): sin filas de domicilio', () => {
    const v = view('NONE', '0.00', null)

    expect([v.valid, v.payableTotal]).toEqual([true, 100000])
    for (const k of ['delivery', 'externalDeliveryPayment', 'customerTotal', 'merchantDeliveryCost', 'thirdPartyPayable']) expect(row(v, k)).toBeUndefined()
  })
})
