/** @jest-environment node */
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { saleTaxSummaryLoader } from './sale-tax-summary'

jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({ models: { SaleTaxLine: { schema: jest.fn() } } }))

describe('saleTaxSummaryLoader (TAX-2.7, listados sin N+1)', () => {
  it('una sola consulta por request para varias ventas, filtrando por tienda', async () => {
    const findAll = jest.fn().mockResolvedValue([
      { saleId: 'S1', taxCode: 'IVA_19', taxKind: 'PERCENT', rate: '19.0000', base: '10000.00', tax: '1900.00', lineCount: 1 },
      { saleId: 'S2', taxCode: 'INC_8', taxKind: 'PERCENT', rate: '8.0000', base: '5000.00', tax: '400.00', lineCount: 2 }
    ])
    const schema = models.SaleTaxLine.schema as unknown as jest.Mock
    schema.mockReturnValue({ findAll })
    const request = {}
    const [s1, s2, s3] = await Promise.all(['S1', 'S2', 'S3'].map(id => saleTaxSummaryLoader(request, 'store1').load(id)))
    expect(findAll).toHaveBeenCalledTimes(1)
    expect(schema).toHaveBeenCalledWith('tenant_store1')
    expect(findAll.mock.calls[0][0].where).toEqual({ saleId: ['S1', 'S2', 'S3'], idStore: 'store1' })
    expect(s1).toEqual([{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900, lineCount: 1 }])
    expect(s2[0]).toMatchObject({ taxCode: 'INC_8', lineCount: 2 })
    expect(s3).toEqual([])
    // Otro request: otra consulta (no hay caché entre requests).
    await saleTaxSummaryLoader({}, 'store1').load('S1')
    expect(findAll).toHaveBeenCalledTimes(2)
  })
})
