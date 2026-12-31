/** @jest-environment node */
const mockTimezone = jest.fn()
const mockByDay = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  loadStoreTimezoneSetting: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('../../../infrastructure/repositories/sequelize.controller.repository', () => ({
  SequelizeStockRepository: jest.fn().mockImplementation(() => ({ findStockMovementsByDay: mockByDay }))
}))

import { stockResolvers } from './stock.resolver'

describe('N6 (D8): movimientos de stock por día en la zona del comercio', () => {
  const byDay = (stockResolvers.Query as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>).getStockMovementsByDay

  it('corta el rango en StoreSettings.timezone de la tienda', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    mockByDay.mockResolvedValue([])
    await byDay(null, { filter: { preset: 'custom', from: '2026-12-31', to: '2026-12-31', timezone: 'America/Bogota' } }, { restaurant: 'st-1' })
    expect(mockTimezone).toHaveBeenCalledWith('st-1')
    expect(mockByDay).toHaveBeenCalledWith({ startAt: '2026-12-31T06:00:00.000Z', endAt: '2027-01-01T06:00:00.000Z' })
  })

  it('sin filtro devuelve todo el histórico sin leer la zona', async () => {
    mockTimezone.mockClear()
    await byDay(null, {}, { restaurant: 'st-1' })
    expect(mockTimezone).not.toHaveBeenCalled()
    expect(mockByDay).toHaveBeenLastCalledWith(undefined)
  })
})
