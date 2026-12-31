import { inspectSale, type SaleSnapshot } from './reconciliation'

const iva = (included: boolean) => ({ code: 'IVA_19', kind: 'PERCENT' as const, rate: '19.0000', amountPerUnit: null, included })
const sale = (over: Partial<SaleSnapshot> = {}, lineTax: unknown = null): SaleSnapshot => ({
  stPId: 'sale-1', pCodeRef: 'REF-1', createdAt: '2026-11-30T15:00:00.000Z', payId: 'pay-1', paymentName: 'Efectivo',
  totalProductsPrice: '10000.00', discountAmount: '0.00', netTotal: '10000.00', valueDelivery: 0, tip: 0, change: 0,
  deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_MISSING',
  lines: [{ shoppingCartId: 'c1', idStore: 's', priceProduct: 10000, cantProducts: 1, free: false,
    products: { ProPrice: 10000, free: false, dataExtra: [] }, ...(lineTax ? { tax: lineTax } : {}) }] as never,
  ...over
})

describe('reconciliación con snapshot fiscal (TAX-2.3)', () => {
  it('venta antigua sin versión: MATCHED como hoy', () => {
    expect(inspectSale(sale())).toMatchObject({ status: 'MATCHED', issues: [] })
  })

  it('IVA excluido: netTotal = bruto + taxAdded → MATCHED y cobro 11.900', () => {
    const row = inspectSale(sale({ netTotal: '11900.00', taxAdded: '1900.00' }, iva(false)))

    expect(row).toMatchObject({ status: 'MATCHED', issues: [], recorded: { gross: '10000.00', net: '11900.00', payable: '11900.00' } })
  })

  it('sin taxAdded en la cabecera la aritmética de la venta excluida no cuadra', () => {
    const row = inspectSale(sale({ netTotal: '11900.00' }, iva(false)))

    expect(row.status).toBe('MISMATCH')
    expect(row.issues).toContain('HEADER_ARITHMETIC_MISMATCH')
  })

  it('IVA incluido: taxAdded 0, montos idénticos a una venta sin impuesto', () => {
    expect(inspectSale(sale({ totalProductsPrice: '11900.00', netTotal: '11900.00', taxAdded: '0.00',
      lines: [{ shoppingCartId: 'c1', idStore: 's', priceProduct: 11900, cantProducts: 1, free: false,
        products: { ProPrice: 11900, free: false, dataExtra: [] }, tax: iva(true) }] as never }))).toMatchObject({ status: 'MATCHED', issues: [] })
  })

  it('taxAdded que no coincide con los snapshots de línea → HEADER_TAX_MISMATCH', () => {
    const row = inspectSale(sale({ netTotal: '11000.00', taxAdded: '1000.00' }, iva(false)))

    expect(row.issues).toContain('HEADER_TAX_MISMATCH')
    expect(row.status).not.toBe('MATCHED')
  })
})
