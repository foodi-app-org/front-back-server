/** @jest-environment node */
import { saleTaxSummaryLoader } from './sale-tax-summary'

const query = jest.fn()

jest.mock('@shared/infrastructure/persistence/partitioning', () => ({
  sequelizeSqlPort: jest.fn(() => ({ query, exec: jest.fn(), table: (name: string) => `"tenant_store1.${name}"` }))
}))
jest.mock('@modules/partitioning/main/partition-catalog', () => ({
  partitionRouter: { forKey: jest.fn(async (_sql: unknown, logical: string, key: string) => `"tenant_store1.${logical}_p_${key.toLowerCase()}"`) }
}))

describe('saleTaxSummaryLoader (TAX-2.7, listados sin N+1)', () => {
  beforeEach(() => query.mockReset())

  it('una localización y una consulta por partición para varias ventas del request', async () => {
    query.mockImplementation(async (sql: string) => sql.includes('sale_index')
      ? [{ saleId: 'S1', partitionKey: 'ALL', saleNo: 1 }, { saleId: 'S2', partitionKey: 'ALL', saleNo: 2 }]
      : [
          { saleNo: 1, taxCode: 'IVA_19', taxKind: 'PERCENT', rate: '19.0000', base: '10000.00', tax: '1900.00', lineCount: 1 },
          { saleNo: 2, taxCode: 'INC_8', taxKind: 'PERCENT', rate: '8.0000', base: '5000.00', tax: '400.00', lineCount: 2 }
        ])
    const request = {}
    const [s1, s2, s3] = await Promise.all(['S1', 'S2', 'S3'].map(id => saleTaxSummaryLoader(request, 'store1').load(id)))

    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls[0][1]).toEqual({ ids: ['S1', 'S2', 'S3'] })
    expect(query.mock.calls[1][0]).toContain('"tenant_store1.sale_tax_p_all"')
    expect(query.mock.calls[1][1]).toEqual({ saleNos: [1, 2] })
    expect(s1).toEqual([{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900, lineCount: 1 }])
    expect(s2[0]).toMatchObject({ taxCode: 'INC_8', lineCount: 2 })
    expect(s3).toEqual([])
    // Otro request: otra consulta (no hay caché entre requests).
    await saleTaxSummaryLoader({}, 'store1').load('S1')
    expect(query).toHaveBeenCalledTimes(4)
  })
})
