/** @jest-environment node */
const mockTimezone = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  DEFAULT_STORE_TIMEZONE: 'America/Bogota',
  loadStoreTimezoneSetting: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('../../../infrastructure/repositories/sequelize.dashboard.repository', () => ({ SequelizeDashboardCommercialRepository: jest.fn() }))

import { defaultProductProfitabilityFilter, resolveFilter } from './dashboard-commercial.resolver'

describe('D8: el resolver del dashboard usa la zona del comercio', () => {
  it('lee StoreSettings.timezone de la tienda y la aplica al filtro', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    const filter = await resolveFilter({ filter: { preset: 'custom', from: '2026-12-31', to: '2026-12-31', timezone: 'America/Bogota' } }, 'st-1')

    expect(mockTimezone).toHaveBeenCalledWith('st-1')
    expect(filter.timezone).toBe('America/Mexico_City')
    expect(filter.startAt).toBe('2026-12-31T06:00:00.000Z')
  })

  it('rentabilidad de un producto: el periodo por defecto termina hoy en la zona del comercio, no en UTC', () => {
    // 2026-12-20 20:30 en Bogotá = 2026-12-21 01:30 UTC.
    const now = new Date('2026-12-21T01:30:00.000Z')

    expect(defaultProductProfitabilityFilter(now, 'America/Bogota')).toEqual({ preset: 'custom', from: '2026-09-22', to: '2026-12-20' })
    expect(defaultProductProfitabilityFilter(now, null)).toEqual({ preset: 'custom', from: '2026-09-22', to: '2026-12-20' })
    expect(defaultProductProfitabilityFilter(now, 'Asia/Tokyo').to).toBe('2026-12-21')
  })
})
