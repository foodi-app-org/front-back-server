/** @jest-environment node */
const mockCreate = jest.fn(async (job: Record<string, unknown>) => ({ id: 'job-1', ...job }))
const mockFindById = jest.fn()
const mockFindByFileName = jest.fn()
const mockUpdate = jest.fn()
const mockExists = jest.fn()
const mockRemove = jest.fn()

jest.mock('../infrastructure/repositories/sequelize-report-job.repository', () => ({
  SequelizeReportJobRepository: jest.fn(() => ({ create: mockCreate, update: mockUpdate, findById: mockFindById, findByFileName: mockFindByFileName }))
}))
jest.mock('../infrastructure/storage/report-storage.service', () => ({ ReportStorageService: jest.fn(() => ({ exists: mockExists, remove: mockRemove })) }))
jest.mock('../application/report-notification.service', () => ({ ReportNotificationService: jest.fn(() => ({ publish: jest.fn() })) }))
jest.mock('../application/report-queue.service', () => ({
  ReportQueueService: { getInstance: () => ({ start: jest.fn(), registerTenant: jest.fn(), enqueue: jest.fn(), processNow: jest.fn() }) }
}))
jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  DEFAULT_STORE_TIMEZONE: 'America/Bogota',
  loadStoreTimezoneSetting: jest.fn(async () => null)
}))

import type { PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

import { ReportCatalogService } from '../application/report-catalog.service'
import { ReportRequestService } from '../application/report-request.service'
import { ReportForbiddenError } from '../application/report-request.validation'
import { canAccessReport } from '../domain/catalog/report-catalog'

/** H1: reports.export no basta; cada informe exige el permiso de datos de su query equivalente. */
describe('permisos por informe', () => {
  const exporter: PermissionMap = { reports: ['read', 'export'], orders: ['read'] }
  const accountant: PermissionMap = { reports: ['read', 'export'], finance: ['read'] }
  const service = (permissions: PermissionMap | null) =>
    new ReportRequestService({ idStore: 'st-1', idUser: 'u-1', permissions }, {} as never)
  const input = (reportIds: string[]) =>
    ({ reportIds, format: 'XLSX', startDate: '2026-11-01', endDate: '2026-11-30' }) as never

  beforeEach(() => {
    mockCreate.mockClear()
    mockFindById.mockReset()
    mockUpdate.mockReset().mockResolvedValue(null)
    mockExists.mockReset().mockReturnValue(true)
    mockRemove.mockReset().mockResolvedValue(undefined)
  })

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

  it('resolveFile: solo el archivo de un reporte propio y con permiso', async () => {
    const job = { id: 'j1', idStore: 'st-1', idUser: 'u-1', reportIds: ['sales.summary'], status: 'COMPLETED', fileName: '1_a_r.xlsx', expiresAt: null, mimeType: 'x/y' }

    mockFindByFileName.mockResolvedValue(null)
    expect(await service(exporter).resolveFile('database.sqlite')).toMatchObject({ success: false })
    mockFindByFileName.mockResolvedValue({ ...job, idUser: 'u-2' })
    expect(await service(exporter).resolveFile(job.fileName)).toMatchObject({ success: false })
    mockFindByFileName.mockResolvedValue(job)
    expect(await service(accountant).resolveFile(job.fileName)).toMatchObject({ success: false })
    expect(await service(exporter).resolveFile(job.fileName)).toEqual({ success: true, fileName: job.fileName, mimeType: 'x/y' })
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

  describe('descarga, cancelación y reintento', () => {
    const completed = { id: 'j', idStore: 'st-1', idUser: 'u-1', status: 'COMPLETED', fileName: 'f.xlsx', reportIds: ['financial.profit'], expiresAt: null }

    it('archivo ausente: vence el job solo si sigue COMPLETED', async () => {
      mockFindById.mockResolvedValue(completed)
      mockExists.mockReturnValue(false)

      expect(await service(accountant).resolveDownload('j')).toEqual({ success: false, message: 'El archivo ya no existe en el servidor.' })
      expect(mockUpdate).toHaveBeenCalledWith('j', { status: 'EXPIRED', fileName: null }, 'COMPLETED')
    })

    it('vencido por TTL: vence el job solo si sigue COMPLETED', async () => {
      mockFindById.mockResolvedValue({ ...completed, expiresAt: new Date(Date.now() - 60_000) })

      expect(await service(accountant).resolveDownload('j')).toEqual({ success: false, message: 'El archivo ha expirado.' })
      expect(mockUpdate).toHaveBeenCalledWith('j', { status: 'EXPIRED', fileName: null }, 'COMPLETED')
      expect(mockRemove).not.toHaveBeenCalled()
    })

    it('vencido por TTL: al marcarlo EXPIRED borra el archivo', async () => {
      mockFindById.mockResolvedValue({ ...completed, expiresAt: new Date(Date.now() - 60_000) })
      mockUpdate.mockResolvedValue({ ...completed, status: 'EXPIRED', fileName: null })

      expect(await service(accountant).resolveDownload('j')).toEqual({ success: false, message: 'El archivo ha expirado.' })
      expect(mockRemove).toHaveBeenCalledWith('f.xlsx')
    })

    it('cancelar con carrera perdida no reporta éxito ni pisa el estado leído', async () => {
      mockFindById.mockResolvedValue({ ...completed, status: 'PROCESSING', fileName: null })

      expect(await service(accountant).cancel('j')).toEqual({ success: false, message: 'La solicitud cambió de estado. Actualiza el historial.' })
      expect(mockUpdate).toHaveBeenCalledWith('j', expect.objectContaining({ status: 'CANCELLED' }), 'PROCESSING')
    })

    it('reintento de un fallido crea un job nuevo con los mismos parámetros', async () => {
      const failed = {
        ...completed, status: 'FAILED', fileName: null, format: 'CSV', startDate: '2026-11-01', endDate: '2026-11-30',
        timezone: 'America/Bogota', filters: { channel: 'POS' }
      }

      mockFindById.mockResolvedValue(failed)

      expect(await service(accountant).retry('j')).toMatchObject({ success: true, message: 'Reintento en proceso.' })
      expect(mockCreate).toHaveBeenCalledTimes(1)
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
        idStore: 'st-1', idUser: 'u-1', reportIds: ['financial.profit'], format: 'CSV',
        startDate: '2026-11-01', endDate: '2026-11-30', filters: { channel: 'POS' }, status: 'PENDING'
      }))
    })
  })
})
