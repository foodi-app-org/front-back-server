/** @jest-environment node */
const mockCreate = jest.fn(async (job: Record<string, unknown>) => ({ id: 'job-1', ...job }))
const mockFindById = jest.fn()
jest.mock('../infrastructure/repositories/sequelize-report-job.repository', () => ({
  SequelizeReportJobRepository: jest.fn(() => ({ create: mockCreate, update: jest.fn(async () => null), findById: mockFindById }))
}))
jest.mock('../infrastructure/storage/report-storage.service', () => ({ ReportStorageService: jest.fn(() => ({ exists: () => true })) }))
jest.mock('../application/report-notification.service', () => ({ ReportNotificationService: jest.fn(() => ({ publish: jest.fn() })) }))
jest.mock('../application/report-queue.service', () => ({
  ReportQueueService: { getInstance: () => ({ start: jest.fn(), registerTenant: jest.fn(), enqueue: jest.fn(), processNow: jest.fn() }) }
}))
jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  DEFAULT_STORE_TIMEZONE: 'America/Bogota',
  loadStoreTimezoneSetting: jest.fn(async () => null)
}))

import { ReportRequestService } from '../application/report-request.service'
import { ReportCatalogService } from '../application/report-catalog.service'
import { ReportForbiddenError } from '../application/report-request.validation'
import { canAccessReport } from '../domain/catalog/report-catalog'
import type { PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

/** H1: reports.export no basta; cada informe exige el permiso de datos de su query equivalente. */
describe('permisos por informe', () => {
  const exporter: PermissionMap = { reports: ['read', 'export'], orders: ['read'] }
  const accountant: PermissionMap = { reports: ['read', 'export'], finance: ['read'] }
  const service = (permissions: PermissionMap | null) =>
    new ReportRequestService({ idStore: 'st-1', idUser: 'u-1', permissions }, {} as never)
  const input = (reportIds: string[]) =>
    ({ reportIds, format: 'XLSX', startDate: '2026-11-01', endDate: '2026-11-30' }) as never

  beforeEach(() => { mockCreate.mockClear(); mockFindById.mockReset() })

  it('financial.* exige finance.read', () => {
    for (const id of ['financial.profit', 'financial.taxesDetail', 'financial.taxes']) {
      expect(canAccessReport(exporter, id)).toBe(false)
      expect(canAccessReport(accountant, id)).toBe(true)
    }
    expect(canAccessReport(exporter, 'sales.summary')).toBe(true)
    expect(canAccessReport(accountant, 'sales.summary')).toBe(false)
    expect(canAccessReport(null, 'sales.summary')).toBe(false)
    expect(canAccessReport({ orders: ['read'] }, 'no.existe')).toBe(false)
  })

  it('sin finance.read: rechaza el exporte completo con FORBIDDEN y no crea el job', async () => {
    await expect(service(exporter).request(input(['sales.summary', 'financial.profit'])))
      .rejects.toBeInstanceOf(ReportForbiddenError)
    await expect(service(exporter).request(input(['financial.taxesDetail']))).rejects.toMatchObject({ reportIds: ['financial.taxesDetail'] })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('con finance.read: crea el job', async () => {
    await service(accountant).request(input(['financial.profit'])).catch(() => undefined)
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ reportIds: ['financial.profit'] }))
  })

  it('getAvailableReports oculta los informes sin permiso', () => {
    const ids = (p: PermissionMap) => new ReportCatalogService().getGrouped(p).flatMap(g => g.reports.map(r => r.id))
    expect(ids(exporter)).toContain('sales.summary')
    expect(ids(exporter)).not.toContain('financial.profit')
    expect(ids(accountant)).toContain('financial.profit')
    expect(new ReportCatalogService().getGrouped(null)).toEqual([])
  })

  it('descarga: exige tienda, usuario y que aún tenga el permiso de cada informe', async () => {
    const job = { id: 'j', idStore: 'st-1', idUser: 'u-1', status: 'COMPLETED', fileName: 'f.xlsx', reportIds: ['financial.profit'], expiresAt: null }
    mockFindById.mockResolvedValue(job)
    expect(await service(exporter).resolveDownload('j')).toEqual({ success: false, message: 'No tienes permiso para descargar este reporte.' })
    expect(await service(accountant).resolveDownload('j')).toMatchObject({ success: true, fileName: 'f.xlsx' })
    mockFindById.mockResolvedValue({ ...job, idStore: 'st-2' })
    expect(await service(accountant).resolveDownload('j')).toMatchObject({ success: false, message: 'Solicitud no encontrada.' })
    mockFindById.mockResolvedValue({ ...job, idUser: 'u-2' })
    expect(await service(accountant).resolveDownload('j')).toMatchObject({ success: false, message: 'Solicitud no encontrada.' })
  })

  it('reintento sin permiso no crea un job nuevo', async () => {
    mockFindById.mockResolvedValue({ id: 'j', idStore: 'st-1', idUser: 'u-1', status: 'FAILED', reportIds: ['financial.profit'] })
    expect(await service(exporter).retry('j')).toMatchObject({ success: false })
    expect(mockCreate).not.toHaveBeenCalled()
  })
})
