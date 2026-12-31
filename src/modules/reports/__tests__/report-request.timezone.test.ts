/** @jest-environment node */
const mockCreate = jest.fn(async (job: Record<string, unknown>) => ({ id: 'job-1', ...job }))
const mockTimezone = jest.fn()

jest.mock('../infrastructure/repositories/sequelize-report-job.repository', () => ({
  SequelizeReportJobRepository: jest.fn(() => ({ create: mockCreate, update: jest.fn(async () => null) }))
}))
jest.mock('../infrastructure/storage/report-storage.service', () => ({ ReportStorageService: jest.fn() }))
jest.mock('../application/report-notification.service', () => ({ ReportNotificationService: jest.fn(() => ({ publish: jest.fn() })) }))
jest.mock('../application/report-queue.service', () => ({
  ReportQueueService: { getInstance: () => ({ start: jest.fn(), registerTenant: jest.fn(), enqueue: jest.fn(), processNow: jest.fn() }) }
}))
jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  DEFAULT_STORE_TIMEZONE: 'America/Bogota',
  loadStoreTimezoneSetting: (...args: unknown[]) => mockTimezone(...args)
}))

import { fullPermissions } from '@shared/infrastructure/authorization/permission-catalog'

import { ReportRequestService } from '../application/report-request.service'

/** D8: la zona del reporte es la regional del comercio; sin configurar, la del cliente o Bogotá. */
describe('ReportRequestService: zona horaria', () => {
  const request = (timezone?: string, reportIds = ['sales.summary']) => new ReportRequestService({ idStore: 'st-1', idUser: 'u-1', permissions: fullPermissions() }, {} as never)
    .request({ reportIds, format: 'XLSX', startDate: '2026-12-01', endDate: '2026-12-01', timezone } as never)
    .catch(() => undefined)

  beforeEach(() => { mockCreate.mockClear(); mockTimezone.mockReset() })

  it('la zona del comercio (otra que Bogotá) gana sobre la del cliente', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    await request('Europe/Madrid')
    expect(mockTimezone).toHaveBeenCalledWith('st-1')
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ timezone: 'America/Mexico_City' }))
  })

  it('sin zona del comercio: la del cliente; sin ninguna: America/Bogota', async () => {
    mockTimezone.mockResolvedValue(null)
    await request('America/Lima')
    expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ timezone: 'America/Lima' }))
    await request(undefined)
    expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ timezone: 'America/Bogota' }))
  })

  it('un exporte con el reporte fiscal usa la hora legal de Colombia para todos sus reportes', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    await request('Europe/Madrid', ['sales.summary', 'financial.taxes'])
    expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ timezone: 'America/Bogota' }))
  })
})
