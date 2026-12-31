/** @jest-environment node */
import { queryTaxReportUnclassified } from '@modules/taxes/infrastructure/tax-report.query'

import { ReportDataService } from '../infrastructure/data/report-data.service'

jest.mock('@modules/taxes/infrastructure/tax-report.query', () => ({
  ...jest.requireActual('@modules/taxes/infrastructure/tax-report.query'),
  queryTaxReport: jest.fn(async () => ({ rows: [], totals: { netBase: 0, netTax: 0, byFamily: [] } })),
  queryTaxReportUnclassified: jest.fn()
}))
jest.mock('@modules/purchases/application/purchase-reports', () => ({ PurchaseReports: jest.fn(() => ({ ready: async () => false })) }))

const build = async () => await new ReportDataService('tenant_x' as never).build('financial.taxes', '2026-11-01', '2026-11-30', 'America/Bogota')
const labels = async () => (await build()).summary?.map(item => item.label)

describe('reporte de impuestos: renglón sin clasificar', () => {
  it('lo incluye con su base y sus ventas', async () => {
    jest.mocked(queryTaxReportUnclassified).mockResolvedValueOnce({ label: 'Sin clasificar', base: 14900.3, lineCount: 3, saleCount: 2 })
    expect((await build()).summary).toEqual(expect.arrayContaining([
      { label: 'Sin clasificar (NO_GRAVADO) — base', value: 14900.3 }, { label: 'Sin clasificar — ventas', value: 2 }
    ]))
  })

  it.each(['SQLITE_ERROR: no such column: pms.taxSource', 'SQLITE_ERROR: no such column: l."taxSource"', 'column pms.taxSource does not exist', 'column "taxSource" does not exist'])(
    'solo se omite si falta la columna: %s', async message => {
      jest.mocked(queryTaxReportUnclassified).mockRejectedValueOnce(new Error(message))
      expect(await labels()).toEqual(['Base neta', 'Impuesto neto', 'IVA descontable de compras y gastos (neto de notas crédito y anulaciones)'])
    })

  it.each(['SQLITE_BUSY: database is locked', 'SQLITE_ERROR: no such column: pms.taxBase', 'SQLITE_CORRUPT: database disk image is malformed'])(
    'otro error falla el reporte, no lo deja incompleto: %s', async message => {
      jest.mocked(queryTaxReportUnclassified).mockRejectedValueOnce(new Error(message))
      await expect(build()).rejects.toThrow(message)
    })
})
