/**
 * R5.02/R5.04 (MUL-1/MUL-3/MUL-4): venta mixta supermercado + restaurante en una tienda (caso 6, AUDIT-BRIEF §24)
 * con el resolutor fiscal REAL: cada categoría aporta su unidad de negocio (CIIU) y el motor desglosa por tarifa.
 * Puertos en memoria (sin BD), igual que register-sale.usecase.test.ts.
 */
import { resolveLineTax } from '@modules/taxes/domain/resolve-line-tax'
import type { TaxProfile } from '@modules/taxes/domain/tax-profile'

import type { RegisterSaleCommand, RegisterSaleDeps } from './register-sale.ports'
import { RegisterSaleUseCase } from './register-sale.usecase'

const RESTAURANT = { taxCode: null, eaId: 'ea-5611', activityCode: '5611' }
const GROCERY = { taxCode: null, eaId: 'ea-4711', activityCode: '4711' }
/** [precio, código explícito del producto, categoría]. Sin código → hereda de la actividad de la categoría. */
const PRODUCTS: Record<string, [number, string | null, typeof RESTAURANT]> = {
  'rest-1': [10800, null, RESTAURANT],
  'super-19': [11900, null, GROCERY],
  'super-5': [10500, 'IVA_5', GROCERY],
  'super-excl': [10000, 'IVA_EXCLUIDO', GROCERY],
  'super-exento': [10000, 'IVA_EXENTO', GROCERY]
}
const store = {
  taxEnabled: true, activity: 'RETAIL_IVA', activitySource: 'MERCHANT', primaryActivity: { code: '4711', name: 'Supermercado' },
  regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: true, isFranchise: false
} as unknown as TaxProfile

function harness () {
  const lines: Array<Record<string, unknown>> = []
  const created: Record<string, unknown>[] = []
  const soldTaxes: unknown[] = []
  const taxes = {
    loadProfile: jest.fn(async () => store),
    resolveLineTax: jest.fn((input: Parameters<typeof resolveLineTax>[0]) => resolveLineTax(input)),
    recordLineTaxes: jest.fn(async () => undefined),
    recordSaleTaxLines: jest.fn(async () => undefined)
  }
  const deps = {
    storeId: 'store-1',
    financialEnabled: false,
    createPayment: () => { throw new Error('not used') },
    runInTransaction: async (work: (tx: unknown) => unknown) => await work('tx'),
    storeExists: async () => true,
    orders: {
      findByReference: async () => null,
      create: async (sale: Record<string, unknown>) => { created.push(sale)

 return { success: true, data: { ...sale, stPId: 'sale-1', id: 'client-1' } } }
    },
    lookups: { concludedStatusId: async () => 'status-concluded', defaultClientId: async () => 'client-1' },
    catalog: {
      lockProducts: async () => undefined,
      getProduct: async (pId: string) => ({ unitPrice: PRODUCTS[pId][0], taxCode: PRODUCTS[pId][1], category: PRODUCTS[pId][2] }),
      getExtras: async () => [],
      readSoldRows: async () => lines.map((l, index) => ({
        shoppingCartId: String(l.shoppingCartId), idStore: 'store-1', priceProduct: l.priceProduct, cantProducts: l.cantProducts,
        free: l.free, tax: soldTaxes[index], products: { ProPrice: PRODUCTS[String(l.pId)][0], free: l.free, dataExtra: [] }
      }))
    },
    stock: { decrementProduct: async () => undefined, decrementExtra: async () => undefined },
    cart: {
      createLine: async (line: Record<string, unknown>) => {
        const shoppingCartId = `cart-${lines.length + 1}`

        lines.push({ ...line, shoppingCartId })

        return { success: true, data: { pId: `sold-${String(line.pId)}`, shoppingCartId } }
      },
      createSoldExtras: async () => ({ success: true }),
      createSoldOptionals: async () => ({ success: true })
    },
    delivery: {
      validateQuote: (raw: unknown) => raw,
      quote: async () => { throw new Error('no delivery') },
      record: async () => undefined,
      getSaleDelivery: async () => null
    },
    validation: { line: () => null, header: (sale: unknown) => ({ errors: null, value: sale }) },
    tables: { findActive: async () => null },
    publishSale: jest.fn(async () => undefined),
    publishTableSale: jest.fn(async () => undefined),
    taxes
  } as unknown as RegisterSaleDeps

  // La fila vendida repite la regla resuelta (lo que persiste recordLineTaxes); una resolución por línea, en orden.
  taxes.resolveLineTax.mockImplementation(input => {
    const resolved = resolveLineTax(input)

    if (resolved) soldTaxes.push({ code: resolved.code, kind: resolved.kind, rate: resolved.rate, included: resolved.included })

    return resolved
  })

  return { useCase: new RegisterSaleUseCase(deps), taxes, created }
}

const command = {
  input: Object.keys(PRODUCTS).map(pId => ({ pId, cantProducts: 1, refCodePid: `ref-${pId}`, dataExtra: [], dataOptional: [] })),
  totalProductsPrice: 53200, pCodeRef: 'SALE-1', shoppingCartRefCode: 'CART-1', tip: 0, change: 0, valueDelivery: 0
} as unknown as RegisterSaleCommand

describe('R5.02/R5.04 venta mixta supermercado + restaurante (caso 6)', () => {
  it('INC 10.800 → 10.000 / 800; IVA19 11.900 → 10.000 / 1.900; IVA5 500; impuestos 3.200 sobre 50.000; eaId por línea y por tarifa', async () => {
    const { useCase, taxes, created } = harness()
    const result = await useCase.execute(command, { userId: 'cashier-1' })

    expect(result.success).toBe(true)
    expect(created[0]).toMatchObject({ taxIncludedTotal: '3200.00' })

    const [{ rows }] = taxes.recordSaleTaxLines.mock.calls[0] as unknown as [{ rows: Array<Record<string, unknown>> }]

    expect(rows).toHaveLength(5)
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'INC_8', base: 10000, tax: 800, eaId: 'ea-5611' }),
      expect.objectContaining({ code: 'IVA_19', base: 10000, tax: 1900, eaId: 'ea-4711' }),
      expect.objectContaining({ code: 'IVA_5', base: 10000, tax: 500, eaId: 'ea-4711' }),
      expect.objectContaining({ code: 'IVA_EXCLUIDO', base: 10000, tax: 0, eaId: 'ea-4711' }),
      expect.objectContaining({ code: 'IVA_EXENTO', base: 10000, tax: 0, eaId: 'ea-4711' })
    ]))
    expect(rows.reduce((sum, row) => sum + Number(row.base), 0)).toBe(50000)
    expect(rows.reduce((sum, row) => sum + Number(row.tax), 0)).toBe(3200)

    const [snapshots] = taxes.recordLineTaxes.mock.calls[0] as unknown as [Array<{ soldPid: string, snapshot: Record<string, unknown> }>]

    expect(snapshots).toHaveLength(5)
    expect(snapshots).toEqual(expect.arrayContaining([
      expect.objectContaining({ soldPid: 'sold-rest-1', snapshot: expect.objectContaining({ taxCode: 'INC_8', taxBase: 10000, taxAmount: 800, eaId: 'ea-5611', taxFamily: 'INC', taxDianCode: '04' }) }),
      expect.objectContaining({ soldPid: 'sold-super-19', snapshot: expect.objectContaining({ taxCode: 'IVA_19', taxBase: 10000, taxAmount: 1900, eaId: 'ea-4711', taxFamily: 'IVA', taxDianCode: '01' }) })
    ]))
  })
})
