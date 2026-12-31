/** @jest-environment node */
const mockTimezone = jest.fn()
const mockLedger = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  loadStoreTimezone: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ authorizedCash: () => ({ storeId: 'st1' }) }))
jest.mock('../../../application/read-models/get-cancellation-settlement-ledger', () => ({
  getCancellationSettlementLedger: (...args: unknown[]) => mockLedger(...args)
}))
jest.mock('../../../main/factories/sale-cancellations.factory', () => ({ SaleCancellationsFactory: jest.fn(), SaleCancellationRecoveryFactory: jest.fn() }))

import { saleCancellationResolvers } from './sale-cancellations.resolver'

describe('N8 (D8): libro de liquidación de anulaciones en la zona del comercio', () => {
  it('corta el rango y rotula la zona con StoreSettings.timezone', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    mockLedger.mockResolvedValue({ rows: [] })
    const result = await saleCancellationResolvers.Query.getSaleCancellationLedger(null, { from: '2026-12-31', to: '2026-12-31' }, {} as never)

    expect(mockTimezone).toHaveBeenCalledWith('st1')
    expect(mockLedger).toHaveBeenCalledWith('st1', new Date('2026-12-31T06:00:00.000Z'), new Date('2027-01-01T06:00:00.000Z'))
    expect(result).toMatchObject({ timezone: 'America/Mexico_City', currency: 'COP' })
  })
})
