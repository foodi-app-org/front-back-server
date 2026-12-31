/** @jest-environment node */
const mockTimezone = jest.fn()
const mockLedger = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  loadStoreTimezone: (...args: unknown[]) => mockTimezone(...args)
}))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ authorizedCash: () => ({ storeId: 'st1' }) }))
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: () => ({}) }))
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({ models: {} }))
jest.mock('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model', () => ({ SequelizeEmployeeModel: {} }))
jest.mock('../../../infrastructure/repositories/refund-settlement-ledger.repository', () => ({
  getRefundSettlementLedger: (...args: unknown[]) => mockLedger(...args)
}))
jest.mock('../../../main/factories/sale-refunds.factory', () => ({ SaleRefundServicesTenantFactory: jest.fn() }))

import { saleRefundResolvers } from './sale-refunds.resolver'

describe('N8 (D8): libro de liquidación de devoluciones en la zona del comercio', () => {
  it('corta el rango y rotula la zona con StoreSettings.timezone', async () => {
    mockTimezone.mockResolvedValue('America/Mexico_City')
    mockLedger.mockResolvedValue({ rows: [] })
    const result = await saleRefundResolvers.Query.getRefundSettlementLedger(null, { from: '2026-12-31', to: '2026-12-31' }, {} as never)

    expect(mockTimezone).toHaveBeenCalledWith('st1')
    expect(mockLedger).toHaveBeenCalledWith({}, 'tenant_st1', 'st1', new Date('2026-12-31T06:00:00.000Z'), new Date('2027-01-01T06:00:00.000Z'))
    expect(result).toMatchObject({ from: '2026-12-31', to: '2026-12-31', timezone: 'America/Mexico_City', currency: 'COP' })
  })
})
