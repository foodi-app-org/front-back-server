import { assertSoldRows, type PricingRow } from './sale-pricing'

const row = (tax?: unknown): PricingRow => ({
  shoppingCartId: 'c1', idStore: 's', priceProduct: 11900, cantProducts: 1, free: false,
  products: { ProPrice: 11900, free: false, dataExtra: [] }, ...(tax ? { tax } : {})
}) as PricingRow
const iva = { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true }

describe('assertSoldRows — snapshot fiscal (TAX-2.3)', () => {
  it('acepta el mismo snapshot aunque la BD devuelva la tasa como DECIMAL string', () => {
    expect(() => assertSoldRows([row(iva)], [row({ ...iva, rate: '19.0000', amountPerUnit: null })])).not.toThrow()
    expect(() => assertSoldRows([row()], [row()])).not.toThrow()
  })

  it('rechaza un snapshot persistido distinto al cobrado (o ausente)', () => {
    expect(() => assertSoldRows([row(iva)], [row({ ...iva, included: false })])).toThrow('Persisted line tax mismatch')
    expect(() => assertSoldRows([row(iva)], [row({ ...iva, rate: 5 })])).toThrow('Persisted line tax mismatch')
    expect(() => assertSoldRows([row(iva)], [row()])).toThrow('Persisted line tax mismatch')
  })
})
