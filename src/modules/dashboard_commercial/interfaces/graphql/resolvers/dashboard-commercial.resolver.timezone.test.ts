/** @jest-environment node */
const mockTimezone = jest.fn()
jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  loadStoreTimezoneSetting: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('../../../infrastructure/repositories/sequelize.dashboard.repository', () => ({ SequelizeDashboardCommercialRepository: jest.fn() }))

import { resolveFilter } from './dashboard-commercial.resolver'

describe('D8: el resolver del dashboard usa la zona del comercio', () => {
  it('lee StoreSettings.timezone de la tienda y la aplica al filtro', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    const filter = await resolveFilter({ filter: { preset: 'custom', from: '2026-12-31', to: '2026-12-31', timezone: 'America/Bogota' } }, 'st-1')
    expect(mockTimezone).toHaveBeenCalledWith('st-1')
    expect(filter.timezone).toBe('America/Mexico_City')
    expect(filter.startAt).toBe('2026-12-31T06:00:00.000Z')
  })
})
