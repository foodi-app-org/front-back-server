/** @jest-environment node */
const mockTimezone = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  loadStoreTimezoneSetting: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('../../../infrastructure/services', () => ({ SalesServicesFactory: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({ models: {} }))

import { rangeOf } from './sales.resolver'

describe('N6 (D8): indicadores de ventas en la zona del comercio', () => {
  it('lee StoreSettings.timezone de la tienda y corta el día en ella', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    const filter = await rangeOf('st-1', { preset: 'custom', from: '2026-12-31', to: '2026-12-31', timezone: 'America/Bogota' })

    expect(mockTimezone).toHaveBeenCalledWith('st-1')
    expect(filter.timezone).toBe('America/Mexico_City')
    expect(filter.startAt).toBe('2026-12-31T06:00:00.000Z')
    expect(filter.endAt).toBe('2027-01-01T06:00:00.000Z')
  })

  it('sin zona configurada usa la del filtro', async () => {
    mockTimezone.mockResolvedValue(null)
    const filter = await rangeOf('st-1', { preset: 'custom', from: '2026-12-31', to: '2026-12-31', timezone: 'America/Bogota' })

    expect(filter.startAt).toBe('2026-12-31T05:00:00.000Z')
  })
})
